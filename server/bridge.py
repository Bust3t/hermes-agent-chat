"""Bridge between the chat server (Node) and the native Hermes gateway protocol.

Connects via the official Hermes client (hermes_cli.gateway_client: gateway discovery, ticket via
an owner-only socket, WebSocket /api/ws) and translates JSON-RPC into JSON lines on stdin/stdout:

  Node → bridge:  {"id": 1, "method": "prompt.submit", "params": {...}, "timeout": 30}
                {"id": 2, "http": {"method": "GET", "path": "/api/mcp/catalog", "body": null}, "timeout": 30}
                {"id": 3, "catalog": "notion"}   — the mcp_servers.<name> block Hermes would write for a catalog entry
                {"id": 4, "transcript": {"session_id": "…", "limit": 500, "offset": 0, "latest": false}}
                                                  — full session transcript (DISPLAY + lineage down to compaction)
                {"respond": "<gateway request id>", "result": {...}}   — response to a server→client request
  bridge → Node:  {"ready": true}
                {"id": 1, "result": {...}}  or  {"id": 1, "error": {"reason": "...", "code": .., "data": {..}}}
                {"id": 2, "result": {"status": 200, "body": <JSON or text>}}
                {"event": {...event params...}}
                {"request": {"id": "...", "method": "approval", "params": {...}}}
                {"closed": "reason"}  — and the process exits; Node restarts the bridge.

Gateway HTTP routes (/api/mcp/… etc.) are called with a one-time native-http ticket over the same
owner-only socket: no Origin, loopback only.

Started with Hermes' venv Python and PYTHONPATH=~/.hermes/hermes-agent.
"""
import asyncio
import json
import math
import sys
import threading
import urllib.error
import urllib.request

from hermes_cli.gateway_client import GatewayClientError, GatewayRPCError, _session_ticket, connect_gateway
from hermes_cli.gateway_runtime import attachable, ensure_gateway_runtime, gateway_profile_home
from hermes_constants import get_hermes_home

out_lock = asyncio.Lock()


async def out(obj):
    line = json.dumps(obj, ensure_ascii=False, default=str)
    async with out_lock:
        sys.stdout.write(line + "\n")
        sys.stdout.flush()


async def handle(client, msg):
    rid = msg.get("id")
    try:
        timeout = msg.get("timeout")
        budget = math.inf if timeout == "inf" else timeout
        result = await client.rpc(msg["method"], _timeout=budget, **(msg.get("params") or {}))
        await out({"id": rid, "result": result})
    except GatewayRPCError as exc:
        await out({"id": rid, "error": {"reason": str(exc), "code": exc.code, "data": exc.data}})
    except Exception as exc:  # transport, timeout
        await out({"id": rid, "error": {"reason": type(exc).__name__, "message": str(exc)[:300]}})


# Gateway is on loopback: a system HTTP(S) proxy only gets in the way here.
_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
_endpoint = None


def _owner(refresh):
    global _endpoint
    if _endpoint is None or refresh:
        home = gateway_profile_home(get_hermes_home())
        res = ensure_gateway_runtime(home, idle_exit=True)
        if not attachable(res):
            raise GatewayClientError(f"Gateway {res.state}: {res.reason_code or 'not_ready'}")
        _endpoint = (home, res.endpoint)
    return _endpoint


def _http(method, path, body, timeout):
    # The gateway listener address changes when the gateway restarts: in that case we look it up again once.
    for attempt in (0, 1):
        home, endpoint = _owner(refresh=attempt == 1)
        headers = {"x-hermes-gateway-ticket": _session_ticket(home, endpoint, purpose="native-http")}
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            headers["content-type"] = "application/json"
        req = urllib.request.Request(endpoint.api_origin + path, data=data, method=method, headers=headers)
        try:
            with _opener.open(req, timeout=timeout) as res:
                status, raw = res.status, res.read()
        except urllib.error.HTTPError as exc:
            status, raw = exc.code, exc.read()
        except OSError:
            if attempt:
                raise
            continue
        text = raw.decode("utf-8", "replace")
        try:
            return {"status": status, "body": json.loads(text)}
        except ValueError:
            return {"status": status, "body": text[:2000]}


def _catalog_config(name):
    # The same block as in Hermes' connection cards: with the tool filter applied, without writing anything.
    from hermes_cli import mcp_catalog

    entry = mcp_catalog.get_entry(name)
    if entry is None:
        raise LookupError(f"not in the catalog: {name}")
    if entry.install is not None:
        raise ValueError("this entry must be installed through Hermes")
    return mcp_catalog.card_install_config(entry)


async def handle_catalog(msg):
    try:
        await out({"id": msg.get("id"), "result": await asyncio.to_thread(_catalog_config, msg["catalog"])})
    except Exception as exc:
        await out({"id": msg.get("id"), "error": {"reason": type(exc).__name__, "message": str(exc)[:300]}})


# ------------------------------------------------------------------ full session transcript
# session.history returns only the current window (after compaction — a single current turn).
# The desktop client reads history from the Hermes repository with view=DISPLAY + include_lineage —
# the same set of rows yields the full lineage all the way to compaction. Opened READ-ONLY:
# the reader never creates, migrates or modifies the database.
def _transcript_page(session_id, limit, offset, latest):
    from persistence_assembly import open_persistence_reader
    from persistence.conversation.messages import TranscriptRead, TranscriptView

    with open_persistence_reader(get_hermes_home()) as store:
        page = store.messages.read_transcript_page(
            session_id,
            TranscriptRead(
                view=TranscriptView.DISPLAY,
                limit=limit,
                offset=offset,
                latest=latest,
                include_lineage=True,
            ),
        )
        return {"rows": [row.as_wire_row() for row in page.rows], "has_more": bool(page.has_more)}


async def handle_transcript(msg):
    rid = msg.get("id")
    req = msg["transcript"]
    try:
        result = await asyncio.to_thread(
            _transcript_page,
            req["session_id"],
            req.get("limit"),
            int(req.get("offset") or 0),
            bool(req.get("latest")),
        )
        await out({"id": rid, "result": result})
    except Exception as exc:
        await out({"id": rid, "error": {"reason": type(exc).__name__, "message": str(exc)[:300]}})


async def handle_http(msg):
    rid = msg.get("id")
    req = msg["http"]
    try:
        result = await asyncio.to_thread(_http, req["method"], req["path"], req.get("body"), msg.get("timeout") or 30)
        await out({"id": rid, "result": result})
    except Exception as exc:
        await out({"id": rid, "error": {"reason": type(exc).__name__, "message": str(exc)[:300]}})


async def pump_events(client):
    while True:
        frame = await client.events.get()
        if isinstance(frame, Exception):
            await out({"closed": str(frame)[:300]})
            return
        if "id" in frame and "method" in frame:
            await out({"request": {"id": frame["id"], "method": frame["method"], "params": frame.get("params") or {}}})
        else:
            await out({"event": frame.get("params") or {}})


async def pump_stdin(client):
    loop = asyncio.get_running_loop()
    # Windows: asyncio's proactor pipe transport cannot read the pipes Node spawns the
    # bridge with (readline fails with OSError 9 "The handle is invalid" even when the
    # transport is kept alive; libuv pipes are not overlapped). Blocking reads work, so
    # pump stdin through a daemon thread feeding an asyncio queue.
    q: asyncio.Queue = asyncio.Queue()

    def _pump() -> None:
        try:
            while True:
                line = sys.stdin.readline()
                if not line:
                    loop.call_soon_threadsafe(q.put_nowait, None)
                    return
                loop.call_soon_threadsafe(q.put_nowait, line)
        except BaseException as exc:  # noqa: BLE001
            loop.call_soon_threadsafe(q.put_nowait, exc)

    threading.Thread(target=_pump, daemon=True).start()
    while True:
        item = await q.get()
        if item is None:
            return  # Node closed stdin — we exit
        if isinstance(item, BaseException):
            raise item
        line = item
        try:
            msg = json.loads(line)
        except ValueError:
            continue
        if "respond" in msg:
            frame = {"jsonrpc": "2.0", "id": msg["respond"]}
            if "error" in msg:
                frame["error"] = msg["error"]
            else:
                frame["result"] = msg.get("result", {})
            await client.websocket.send(json.dumps(frame))
        elif "http" in msg:
            asyncio.create_task(handle_http(msg))
        elif "catalog" in msg:
            asyncio.create_task(handle_catalog(msg))
        elif "transcript" in msg:
            asyncio.create_task(handle_transcript(msg))
        elif "method" in msg:
            asyncio.create_task(handle(client, msg))


async def main():
    try:
        async with connect_gateway() as client:
            caps = await client.rpc("client.capabilities", server_requests=True)
            await out({"ready": True, "capabilities": caps})
            done, pending = await asyncio.wait(
                [asyncio.create_task(pump_events(client)), asyncio.create_task(pump_stdin(client))],
                return_when=asyncio.FIRST_COMPLETED,
            )
            for task in pending:
                task.cancel()
    except Exception as exc:
        await out({"closed": f"{type(exc).__name__}: {exc}"[:300]})


if __name__ == "__main__":
    asyncio.run(main())

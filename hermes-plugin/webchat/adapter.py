"""Web chat as a Hermes delivery address: scheduled jobs and send_message.

Send-only. Hermes passes text and files, the plugin POSTs them to the chat hook. Conversations with the chat
go separately, over the gateway's native protocol. The channel (chat_id) is a chat in the web chat: "schedule"
becomes the "Schedule" chat, any other name — a chat with that name.

Settings (strongest to weakest): WEBCHAT_* variables in ~/.hermes/.env → config.json next to
this file (written by the chat's scripts/install-hermes-plugin.sh) → default values.
  url         hook address, default http://127.0.0.1:5190/api/hooks/hermes
  host        Host header if the chat sits behind a router that tells sites apart by Host
  token_file  file with the hook token (data/.hermes-hook-token in the chat directory)
  home        default channel (schedule)
"""

import asyncio
import json
import logging
import os
from pathlib import Path
from typing import Any, Optional

try:
    import httpx
    HTTPX_AVAILABLE = True
except ImportError:  # httpx is a Hermes dependency itself, but we check honestly
    HTTPX_AVAILABLE = False
    httpx = None  # type: ignore[assignment]

from gateway.config import Platform, PlatformConfig
from gateway.platforms._shared import get_scoped_secret as _get_scoped_secret, send_error
from gateway.platforms.base import BasePlatformAdapter, SendResult

logger = logging.getLogger(__name__)

NAME = "webchat"
HOME = "schedule"
MAX_MESSAGE_LENGTH = 100_000  # the chat renders Markdown and has no messenger limits


_CONFIG_FILE = Path(__file__).with_name("config.json")


def _file_config() -> dict:
    try:
        data = json.loads(_CONFIG_FILE.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _setting(env: str, key: str, default: str) -> str:
    return (_get_scoped_secret(env, "") or "").strip() or str(_file_config().get(key) or "").strip() or default


def _url() -> str:
    return _setting("WEBCHAT_URL", "url", "http://127.0.0.1:5190/api/hooks/hermes")


def _host() -> str:
    return _setting("WEBCHAT_HOST", "host", "")


def _home() -> str:
    return _setting("WEBCHAT_HOME_CHANNEL", "home", HOME)


def _token_file() -> Path:
    return Path(os.path.expanduser(_setting("WEBCHAT_TOKEN_FILE", "token_file", "")))


def _token() -> str:
    path = _token_file()
    if not str(path) or str(path) == ".":
        return ""
    try:
        return path.read_text(encoding="utf-8").strip()
    except OSError:
        return ""


def _paths(media_files: Any) -> list[str]:
    """``media_files`` arrives both as a list of paths and as a list of (path, is_voice)."""
    out: list[str] = []
    for item in media_files or []:
        path = item[0] if isinstance(item, (list, tuple)) and item else item
        if path:
            out.append(str(path))
    return out


async def _post(channel: str, text: str, media: Optional[list[str]] = None) -> dict:
    """Send into the chat. The router wakes a sleeping chat within a few seconds, so the timeout is generous and there is a retry."""
    if not HTTPX_AVAILABLE:
        return send_error("webchat: httpx is not installed")
    token = _token()
    if not token:
        return send_error("webchat: no hook token — run scripts/install-hermes-plugin.sh in the chat directory")
    payload = {"channel": channel or _home(), "text": text or "", "media": media or []}
    headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
    if _host():
        headers["Host"] = _host()
    last = ""
    for attempt in range(3):
        try:
            async with httpx.AsyncClient(timeout=60.0) as client:
                resp = await client.post(_url(), json=payload, headers=headers)
            if resp.status_code < 300:
                data = resp.json()
                return {"success": True, "platform": NAME, "chat_id": payload["channel"], "message_id": data.get("message_id")}
            last = f"HTTP {resp.status_code}: {resp.text[:200]}"
            if resp.status_code not in (502, 503, 504):
                break
        except Exception as e:  # the router is still waking the chat
            last = str(e) or type(e).__name__
        await asyncio.sleep(2 * (attempt + 1))
    return send_error(f"webchat: {last}")


def _result(r: dict) -> SendResult:
    if r.get("success"):
        return SendResult(success=True, message_id=str(r.get("message_id") or ""))
    return SendResult(success=False, error=str(r.get("error") or "unknown error"))


class WebchatAdapter(BasePlatformAdapter):
    """Outbound-only adapter: no incoming messages, conversations go over the native protocol."""

    MAX_MESSAGE_LENGTH = MAX_MESSAGE_LENGTH

    def __init__(self, config: PlatformConfig):
        super().__init__(config=config, platform=Platform(NAME))

    async def connect(self, *, is_reconnect: bool = False) -> bool:
        if not HTTPX_AVAILABLE:
            logger.warning("[%s] httpx is not installed", self.name)
            return False
        if not _token():
            logger.warning("[%s] no hook token — run scripts/install-hermes-plugin.sh in the chat directory", self.name)
            return False
        self._mark_connected()
        logger.info("[%s] Ready to send to %s", self.name, _url())
        return True

    async def disconnect(self) -> None:
        self._mark_disconnected()

    async def send(self, chat_id: str, content: str, reply_to: Optional[str] = None,
                   metadata: Optional[dict[str, Any]] = None) -> SendResult:
        return _result(await _post(chat_id, content))

    async def _send_file(self, chat_id: str, path: str, caption: Optional[str]) -> SendResult:
        return _result(await _post(chat_id, caption or "", [path]))

    async def send_document(self, chat_id: str, file_path: str, caption: Optional[str] = None,
                            file_name: Optional[str] = None, reply_to: Optional[str] = None,
                            metadata: Optional[dict[str, Any]] = None, **kwargs) -> SendResult:
        return await self._send_file(chat_id, file_path, caption)

    async def send_voice(self, chat_id: str, audio_path: str, caption: Optional[str] = None,
                         reply_to: Optional[str] = None, metadata: Optional[dict[str, Any]] = None,
                         **kwargs) -> SendResult:
        return await self._send_file(chat_id, audio_path, caption)

    async def send_video(self, chat_id: str, video_path: str, caption: Optional[str] = None,
                         reply_to: Optional[str] = None, metadata: Optional[dict[str, Any]] = None,
                         **kwargs) -> SendResult:
        return await self._send_file(chat_id, video_path, caption)

    async def send_image_file(self, chat_id: str, image_path: str, caption: Optional[str] = None,
                              reply_to: Optional[str] = None, metadata: Optional[dict[str, Any]] = None,
                              **kwargs) -> SendResult:
        return await self._send_file(chat_id, image_path, caption)

    async def send_image(self, chat_id: str, image_url: str, caption: Optional[str] = None,
                         reply_to: Optional[str] = None, metadata: Optional[dict[str, Any]] = None,
                         **kwargs) -> SendResult:
        text = f"{caption}\n\n{image_url}" if caption else image_url
        return _result(await _post(chat_id, text))

    async def send_typing(self, chat_id: str, metadata=None) -> None:
        return None

    async def get_chat_info(self, chat_id: str) -> dict[str, Any]:
        name = "Schedule" if (chat_id or _home()) == HOME else chat_id
        return {"name": name, "type": "dm", "chat_id": chat_id}


async def _standalone_send(pconfig, chat_id: str, message: str, *, thread_id: Optional[str] = None,
                           media_files: Optional[list] = None, force_document: bool = False,
                           caption: Optional[str] = None, **kwargs) -> dict:
    """Sending outside the gateway process: scheduled jobs, CLI."""
    text = message or caption or ""
    return await _post(chat_id, text, _paths(media_files))


def _target_ref(ref: str):
    """``webchat:<channel>``: any non-empty name is a channel (chat) in the web chat."""
    name = (ref or "").strip()
    return (name, None) if name else None


def _env_enablement() -> dict:
    """Plugin enabled with no variables at all: the default channel is the "Schedule" chat."""
    return {"home_channel": {"chat_id": _home(), "name": "Schedule"}}


def _check() -> bool:
    return HTTPX_AVAILABLE


def _is_connected(config) -> bool:
    return bool(_token())


# The chat shows clarify tool questions as a card with option buttons and a field for your own answer.
# Without the hint the model usually lists the options as text, and you can't tap those.
CHOICES_HINT = (
    "Offering choices: when you need the user to pick between a few concrete options before you continue "
    "(\"A or B?\", \"which one?\", numbered alternatives), call the clarify tool with them as choices instead of "
    "listing them in prose. The user's chat shows each choice as a tappable button and always lets them type "
    "their own answer, so keep labels short (details go in the question), up to 4, recommended first. "
    "Don't ask about things you can reasonably decide yourself."
)


def _choices_section(info) -> str:
    """Only sessions that have the card: the chat creates them as "cli" (same as the classic Hermes terminal, which has its own panel)."""
    return CHOICES_HINT if info.get("platform") == "cli" else ""


def register(ctx) -> None:
    """Plugin entry point."""
    if hasattr(ctx, "register_system_prompt_section"):
        ctx.register_system_prompt_section("webchat-choices", _choices_section)
    ctx.register_platform(
        name=NAME,
        label="Web chat",
        adapter_factory=lambda cfg: WebchatAdapter(cfg),
        check_fn=_check,
        is_connected=_is_connected,
        target_ref_syntax_fn=_target_ref,
        dashboard_description="A self-hosted web chat for Hermes: delivery of job results and send_message.",
        env_enablement_fn=_env_enablement,
        cron_deliver_env_var="WEBCHAT_HOME_CHANNEL",
        standalone_sender_fn=_standalone_send,
        max_message_length=MAX_MESSAGE_LENGTH,
        emoji="💬",
        pii_safe=True,
        allow_update_command=False,
        platform_hint=(
            "The webchat platform is the user's private web chat. It renders Markdown, "
            "tables and code, and shows audio, video, images and files from MEDIA: lines as players and cards. "
            "Use target 'webchat' for the default 'Schedule' chat, or 'webchat:<name>' for a chat with that name."
        ),
    )

"""Voice for the chat: speech recognition and speech synthesis with Hermes own facilities (stt and tts settings in config.yaml).

A long-lived process in the Hermes environment (the command comes from `hermes --print-runtime-command`): the local
Whisper model is loaded once and stays in memory between recordings. Requests are JSON lines on stdin:
  {"id": 1, "op": "stt", "path": "/…/voice.m4a"}         → {"id": 1, "text": "…"}
  {"id": 2, "op": "tts", "text": "…", "out": "/…/a.mp3"}  → {"id": 2, "files": ["/…/a.mp3"]}
An error — {"id": …, "error": "…"}. The process exits when stdin is closed.
"""
import json
import sys

# Language hint for the local Whisper: without it, it often "translates" Ukrainian into English.
# The language stays auto-detected, so Russian or English are recognised as they are.
STT_PROMPT = "Привіт. Це повідомлення українською."


def stt(path: str) -> str:
    from tools import transcription_tools as tt

    cfg = tt._load_stt_config()
    provider = tt._get_provider(cfg)
    if provider == "local":
        model = (cfg.get("local") or {}).get("model") or tt.DEFAULT_LOCAL_MODEL
        result = tt._transcribe_local(path, model, prompt=STT_PROMPT)
    else:
        result = tt.transcribe_audio(path, source="webchat")
    if not result.get("success"):
        raise RuntimeError(result.get("error") or "could not recognise")
    return (result.get("transcript") or "").strip()


def tts(text: str, out: str) -> list:
    from tools.tts_tool import text_to_speech_tool

    result = json.loads(text_to_speech_tool(text, output_path=out))
    if not result.get("success"):
        raise RuntimeError(result.get("error") or "could not speak")
    return result.get("file_paths") or [result["file_path"]]


def main():
    for line in sys.stdin:
        try:
            req = json.loads(line)
        except ValueError:
            continue
        rid = req.get("id")
        try:
            if req.get("op") == "stt":
                res = {"id": rid, "text": stt(req["path"])}
            elif req.get("op") == "tts":
                res = {"id": rid, "files": tts(req["text"], req["out"])}
            else:
                res = {"id": rid, "error": "unknown action"}
        except Exception as exc:  # one answer per request, no matter what happens
            res = {"id": rid, "error": f"{type(exc).__name__}: {exc}"[:300]}
        sys.stdout.write(json.dumps(res, ensure_ascii=False) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()

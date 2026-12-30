"""Authenticated access to the running workbench. No server imports."""

import json
import os
import socket
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import ProxyHandler, Request, build_opener, urlopen

from vsr.config import home

_START_SERVER = "No running vsr server. Start it with `vsr serve`."


def _show_connection():
    if (url := os.environ.get("VSR_URL")) is not None:
        token = os.environ.get("VSR_TOKEN")
        if not token:
            raise RuntimeError("Set VSR_TOKEN when using VSR_URL.")
        if urlsplit(url).hostname in {"127.0.0.1", "localhost", "::1"}:
            return url.rstrip("/"), token, build_opener(ProxyHandler({})).open
        return url.rstrip("/"), token, urlopen

    try:
        runtime = json.loads((home() / "runtime.json").read_text())
        if runtime["hostname"] != socket.gethostname():
            raise RuntimeError("The vsr runtime hostname differs from this host. Use VSR_URL.")
        os.kill(runtime["pid"], 0)
    except (FileNotFoundError, ProcessLookupError) as exc:
        raise RuntimeError(_START_SERVER) from exc
    direct_opener = build_opener(ProxyHandler({}))
    return f"http://127.0.0.1:{runtime['port']}", runtime["token"], direct_opener.open


def _request(path: str, frame: bytes | None = None) -> bytes:
    url, token, open_request = _show_connection()
    request = Request(f"{url}/api{path}", data=frame)
    if frame is not None:
        request.add_header("Content-Type", "application/octet-stream")
    request.add_unredirected_header("Authorization", f"Bearer {token}")
    try:
        with open_request(request) as response:
            return response.read()
    except HTTPError:
        raise
    except (URLError, TimeoutError) as exc:
        raise RuntimeError(_START_SERVER) from exc


def lanes() -> list[dict]:
    """Return a fresh snapshot of lane metadata in workbench order."""
    return json.loads(_request("/session"))["lanes"]


def audio(lane: str | int = 0):
    """Read editable samples by lane ID or zero-based audio index. Return ([C,N], sr)."""
    from vsr.frame import decode_frame

    tracks = [item for item in lanes() if item["kind"] == "audio"]
    info = tracks[lane] if isinstance(lane, int) else {item["id"]: item for item in tracks}[lane]
    t0 = info["offset"]
    query = urlencode({"t0": t0, "t1": t0 + info["samples"] / info["sr"], "sr": info["sr"]})
    data, meta = decode_frame(_request(f"/lanes/{info['id']}/pcm?{query}"))
    return data.copy(), meta["sr"]

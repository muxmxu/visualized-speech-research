"""Read-only listening for other devices: the shared app, its state and its background process."""

import contextlib
import http.client
import ipaddress
import json
import os
import secrets
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import BoundedSemaphore
from urllib.parse import parse_qs, quote, urlsplit

import uvicorn
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, FiniteFloat, TypeAdapter

from vsr.cli import open_private, request, running, write_runtime
from vsr.config import home
from vsr.io.listening import catalog, is_pack, metadata_stat, pack_roots, verify_pack
from vsr.server import base
from vsr.server.routes_listening import register_reading

DEFAULT_PORT = 8790
PEER_ERRORS = (OSError, ValueError, http.client.HTTPException)
PEER_SECONDS = 3
PEER_BYTES = 4 << 20


class PeerEntry(BaseModel):
    """What the page uses of a registered node's answer; anything else is dropped."""

    model_config = ConfigDict(strict=True)
    root: str
    name: str
    node: str
    modified: FiniteFloat


PEER_ANSWER = TypeAdapter(list[PeerEntry])


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """A registered node must not send this one to another address."""

    def redirect_request(self, *args):
        return None


def load_state() -> dict:
    """The link token and the registered sources; a fresh token when there is no file."""
    path = home() / "share.json"
    if not path.exists():
        return {"token": secrets.token_urlsafe(32), "sources": []}
    return json.loads(path.read_text())


def save_state(state: dict) -> None:
    home().mkdir(parents=True, exist_ok=True)
    # mkstemp creates the file with mode 0600.
    fd, temporary = tempfile.mkstemp(dir=home(), prefix=".share-")
    try:
        with os.fdopen(fd, "w") as file:
            json.dump(state, file)
        os.replace(temporary, home() / "share.json")
    finally:
        Path(temporary).unlink(missing_ok=True)


def link_parts(link: str) -> tuple[str, str]:
    url = urlsplit(link)
    token = parse_qs(url.fragment).get("token")
    if not url.netloc or not token:
        raise ValueError("Not a link printed by vsr listen --host")
    return url.netloc, token[0]


def peer_catalog(netloc: str, token: str) -> list[dict]:
    query = urllib.request.Request(
        f"http://{netloc}/api/listening/catalog?local=1",
        headers={"Authorization": f"Bearer {token}"},
    )
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect)
    deadline = time.monotonic() + PEER_SECONDS
    body = b""
    with opener.open(query, timeout=PEER_SECONDS) as response:
        # The timeout covers one read, so a slow or endless answer needs its own limits.
        while chunk := response.read1(1 << 16):
            body += chunk
            if len(body) > PEER_BYTES or time.monotonic() > deadline:
                raise ValueError("The answer is too slow or too large")
    # ValidationError is a ValueError, also for bad JSON, lone surrogates and deep nesting.
    return [entry.model_dump() for entry in PEER_ANSWER.validate_json(body)]


def peer_entries(link: str) -> list[dict]:
    netloc, token = link_parts(link)
    try:
        entries = peer_catalog(netloc, token)
    except PEER_ERRORS as exc:
        return [{"name": netloc, "error": str(exc)}]
    prefix = f"http://{netloc}/#token={token}&listen="
    return [entry | {"url": prefix + quote(entry["root"], safe="")} for entry in entries]


def local_packs(sources: list[str]) -> list[Path]:
    return list(
        dict.fromkeys(
            pack
            for source in sources
            if not source.startswith("http://")
            for pack in pack_roots(Path(source))
        )
    )


def create_share_app(local_token: str) -> FastAPI:
    """Listening only. `local_token` lets this machine's CLI find the running process.

    The link token is reread for each request, so deleting share.json revokes links at once.
    """
    app = base.create_base(lambda: [local_token, load_state()["token"]])

    # Replaces the workbench's body, which holds the traceback: the static route needs no
    # token. The server still logs the traceback, to server.log.
    @app.exception_handler(Exception)
    async def internal_error(request: Request, exc: Exception):
        return JSONResponse(
            {"error": "Internal error", "detail": "An internal error occurred", "traceback": None},
            status_code=500,
        )

    def locate(raw: str) -> Path:
        if raw not in map(str, local_packs(load_state()["sources"])):
            raise HTTPException(404, "This listening pack is not shared")
        return Path(raw)

    @app.get("/api/ping")
    async def ping():
        return {"ok": True, "share": True}

    @app.get("/api/listening/catalog")
    def library(local: bool = False):
        sources = load_state()["sources"]
        node = socket.gethostname()
        entries = [
            {
                "root": str(pack),
                "name": pack.name,
                "node": node,
                "modified": metadata_stat(pack).st_mtime,
            }
            for pack in local_packs(sources)
        ]
        if not local:
            links = [source for source in sources if source.startswith("http://")]
            with ThreadPoolExecutor() as pool:
                entries += [entry for found in pool.map(peer_entries, links) for entry in found]
        # Unreachable nodes last, packs newest first.
        return sorted(entries, key=lambda e: ("error" in e, -e.get("modified", 0)))

    register_reading(app, BoundedSemaphore(1), locate)
    base.register_static(app)
    return app


def check_address(raw: str) -> str:
    address = ipaddress.IPv4Address(raw)
    if address.is_unspecified or address.is_global:
        raise ValueError(
            f"{raw} is refused: this service must not be reachable from the internet. "
            "Use a loopback, private or 100.64.0.0/10 address of this machine."
        )
    return str(address)


def register_source(raw: str) -> tuple[str, bool]:
    """Check one SOURCE argument. Returns what share.json stores and whether it is a pack."""
    if raw.startswith("http://"):
        netloc, token = link_parts(raw)
        try:
            peer_catalog(netloc, token)
        except PEER_ERRORS as exc:
            raise ValueError(f"Cannot read the listening service at {netloc}: {exc}") from exc
        return f"http://{netloc}/#token={token}", False
    path = Path(raw).expanduser().resolve()
    entry = catalog(path)[0]
    # A file that names a pack, the pack itself, or a scene folder or WAV inside it.
    if path.is_file() or is_pack(path) or "scene" in entry:
        root = Path(entry["root"])
        verify_pack(root)
        return str(root), True
    return str(path), False


def shared_runtime() -> dict | None:
    runtime = running()
    if runtime and not request(runtime, "ping").get("share"):
        raise ValueError(f"{home()} belongs to another vsr server; choose another VSR_HOME")
    return runtime


def start(host: str, port: int) -> dict:
    log = home() / "server.log"
    with open_private(log) as output:
        process = subprocess.Popen(
            # -P: do not import from the directory where the command was typed.
            [sys.executable, "-P", "-m", "vsr.server.share", host, str(port)],
            stdin=subprocess.DEVNULL,
            stdout=output,
            stderr=output,
            start_new_session=True,
        )
    deadline = time.monotonic() + 60
    while process.poll() is None and time.monotonic() < deadline:
        runtime = running()
        if runtime and runtime["pid"] == process.pid:
            return runtime
        time.sleep(0.1)
    process.kill()
    process.wait()
    end = log.read_text(errors="replace")[-4000:]
    raise RuntimeError(f"The listening service did not start:\n{end}")


def share(host: str, port: int | None, raws: list[str]) -> str:
    """Register the sources, start or reuse the service and return the link to open."""
    host = check_address(host)
    if not (base.WEB / "index.html").is_file():
        raise ValueError("The frontend is not built: run `npm ci && npm run build` in frontend/")
    runtime = shared_runtime()
    if runtime and (runtime["host"] != host or port not in (None, runtime["port"])):
        raise ValueError(
            f"The listening service already runs on {runtime['host']}:{runtime['port']}; "
            "run `vsr listen --stop` first"
        )
    sources = [register_source(raw) for raw in raws]
    state = load_state()
    # One entry per node: a newer link replaces one whose token may be dead.
    merged = {
        link_parts(source)[0] if source.startswith("http://") else source: source
        for source in state["sources"] + [source for source, _ in sources]
    }
    state["sources"] = list(merged.values())
    save_state(state)
    runtime = runtime or start(host, DEFAULT_PORT if port is None else port)
    link = f"http://{host}:{runtime['port']}/#token={state['token']}"
    if len(sources) == 1 and sources[0][1]:
        link += "&listen=" + quote(sources[0][0], safe="")
    return link


def stop() -> bool:
    """End the running service; False when there is none."""
    runtime = shared_runtime()
    if runtime is None:
        return False
    os.kill(runtime["pid"], signal.SIGTERM)
    with contextlib.suppress(ProcessLookupError):
        while True:
            os.kill(runtime["pid"], 0)
            time.sleep(0.05)
    # uvicorn re-raises SIGTERM after shutting down, so the server cannot remove this itself.
    (home() / "runtime.json").unlink(missing_ok=True)
    return True


def main() -> None:
    host, port = sys.argv[1], int(sys.argv[2])
    # Bind before writing runtime.json, so a taken port leaves no runtime behind.
    with socket.create_server((host, port)) as listener:
        token = secrets.token_urlsafe(32)
        write_runtime(host, listener.getsockname()[1], token)
        uvicorn.run(
            create_share_app(token),
            host=host,
            port=port,
            fd=listener.fileno(),
            access_log=False,
            # A client that stopped reading must not keep `--stop` waiting.
            timeout_graceful_shutdown=3,
        )


if __name__ == "__main__":
    main()

import contextlib
import errno
import ipaddress
import json
import os
import re
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from vsr import cli
from vsr.frame import decode_frame
from vsr.server import base, routes_listening, share
from vsr.server.app import create_app

ALLOWED = {
    ("GET", "/api/ping"),
    ("GET", "/api/listening/catalog"),
    ("POST", "/api/listening/pack"),
    ("POST", "/api/listening/scene"),
    ("POST", "/api/listening/spectra"),
}
# The real CLI with a stand-in for the built frontend, so the test does not need npm.
CLI = (
    "import sys; from pathlib import Path; from vsr.server import base; "
    "base.WEB = Path(sys.argv.pop(1)); from vsr.cli import main; main()"
)


def make_pack(root, scenes=("first", "second"), extra=None):
    samples = np.random.default_rng(0).integers(-32768, 32768, (800, 2), dtype=np.int16)
    samples[0] = (-32768, 32767)
    for scene in scenes:
        (root / scene).mkdir(parents=True)
        for name in ("ref", "sep"):
            sf.write(root / scene / f"{name}.wav", samples, 8000, subtype="PCM_16")
    (root / "comparison.toml").write_text(
        "".join(f'[[conditions]]\nid="{i}"\nlabel="{i}"\nnote="{i}"\n' for i in ("ref", "sep"))
    )
    manifest = {
        "scenes": [{"dir": s, "tracks": {"ref": {}, "sep": {}}} for s in scenes],
        **(extra or {}),
    }
    (root / "manifest.json").write_text(json.dumps(manifest))
    return root


def bearer(token):
    return {"Authorization": f"Bearer {token}"}


def free_port():
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]


@pytest.fixture
def home(tmp_path, monkeypatch):
    path = tmp_path / "home"
    monkeypatch.setenv("VSR_HOME", str(path))
    return path


@pytest.fixture
def web(tmp_path):
    path = tmp_path / "web"
    path.mkdir()
    (path / "index.html").write_text("<!doctype html>")
    return path


def shared_client(*sources):
    share.save_state({"token": "link", "sources": [str(source) for source in sources]})
    return TestClient(share.create_share_app("local"), headers=bearer("link"))


@pytest.mark.parametrize("address", ["0.0.0.0", "8.8.8.8"])
def test_internet_reachable_addresses_are_refused(address):
    with pytest.raises(ValueError, match="internet"):
        share.check_address(address)


@pytest.mark.parametrize("address", ["::1", "localhost"])
def test_non_ipv4_addresses_are_refused(address):
    with pytest.raises(ipaddress.AddressValueError):
        share.check_address(address)


@pytest.mark.parametrize("address", ["127.0.0.1", "10.0.0.1", "192.168.1.2", "100.64.0.10"])
def test_private_addresses_are_accepted(address):
    assert share.check_address(address) == address


def test_refused_address_is_a_parser_error_that_says_why(home, monkeypatch, capsys):
    monkeypatch.setattr(sys, "argv", ["vsr", "listen", "--host", "0.0.0.0"])
    with pytest.raises(SystemExit):
        cli.main()
    assert "must not be reachable from the internet" in capsys.readouterr().err
    assert not home.exists()


def test_broken_pack_names_the_scene_and_starts_nothing(tmp_path, home, web, monkeypatch, capsys):
    pack = make_pack(tmp_path / "pack")
    (pack / "second" / "sep.wav").unlink()
    monkeypatch.setattr(base, "WEB", web)
    argv = ["vsr", "listen", "--host", "127.0.0.1", "--port", str(free_port()), str(pack)]
    monkeypatch.setattr(sys, "argv", argv)
    with pytest.raises(SystemExit):
        cli.main()
    output = capsys.readouterr()
    assert "Scene second" in output.err and "sep.wav" in output.err
    assert output.out == ""
    assert not home.exists()


def test_unbuilt_frontend_is_reported(tmp_path, home, monkeypatch):
    monkeypatch.setattr(base, "WEB", tmp_path / "absent")
    with pytest.raises(ValueError, match="npm run build"):
        share.share("127.0.0.1", None, [])


def test_shared_app_has_only_the_listening_routes(home):
    workbench = create_app("secret", "cpu")
    shared = share.create_share_app("local")
    served = {
        (method, route.path)
        for route in shared.routes
        if isinstance(route, APIRoute) and route.path.startswith("/api")
        for method in route.methods
    }
    assert served == ALLOWED
    others = {
        (method, re.sub(r"\{\w+\}", "x", route.path))
        for route in workbench.routes
        if isinstance(route, APIRoute) and route.path.startswith("/api")
        for method in route.methods
    } - ALLOWED
    assert ("POST", "/api/listening/edit") in others and ("GET", "/api/fs/list") in others
    client = TestClient(shared, headers=bearer("local"))
    for method, path in others:
        assert client.request(method, path).status_code in (404, 405), (method, path)
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect("/ws?token=local"):
            pass


def test_only_registered_packs_are_readable_and_only_with_a_token(tmp_path, home):
    pack = make_pack(tmp_path / "tree" / "pack")
    other = make_pack(tmp_path / "other")
    with shared_client(pack.parent) as client:
        catalog = client.get("/api/listening/catalog").json()
        assert [(e["root"], e["name"], e["node"]) for e in catalog] == [
            (str(pack), "pack", socket.gethostname())
        ]
        assert client.post("/api/listening/pack", json={"path": str(pack)}).status_code == 200
        for path in (str(other), str(pack / "first"), f"{pack}/../pack", "\0"):
            for route, body in (("pack", {}), ("scene", {"scene": 0}), ("spectra", {"scene": 0})):
                response = client.post(f"/api/listening/{route}", json={"path": path} | body)
                assert response.status_code == 404, (route, path)
        for headers in ({"Authorization": ""}, bearer("wrong"), {"Authorization": b"Bearer \xff"}):
            assert client.get("/api/ping", headers=headers).status_code == 401
            assert client.get("/api/listening/catalog", headers=headers).status_code == 401
        assert client.get("/api/ping").json() == {"ok": True, "share": True}


def test_deleted_source_directory_is_skipped(tmp_path, home):
    pack = make_pack(tmp_path / "pack")
    with shared_client(tmp_path / "gone", pack) as client:
        assert [e["name"] for e in client.get("/api/listening/catalog").json()] == ["pack"]


def test_a_file_or_folder_inside_a_pack_shares_the_pack(tmp_path, home):
    pack = make_pack(tmp_path / "tree" / "pack")
    for source in (pack / "second", pack / "second" / "sep.wav", pack / "manifest.json"):
        assert share.register_source(str(source)) == (str(pack), True)
    # A pack with only a manifest.json is shared too, directly or through a folder of packs.
    (pack / "comparison.toml").unlink()
    assert share.register_source(str(pack)) == (str(pack), True)
    assert share.register_source(str(pack.parent)) == (str(pack.parent), False)
    with shared_client(pack.parent) as client:
        [entry] = client.get("/api/listening/catalog").json()
        assert entry["root"] == str(pack)
        assert entry["modified"] == (pack / "manifest.json").stat().st_mtime
        assert client.post("/api/listening/pack", json={"path": str(pack)}).status_code == 200


def test_scene_is_lossless_int16_and_unknown_manifest_fields_survive(tmp_path, home):
    pack = make_pack(tmp_path / "pack", extra={"checkpoints": {"sep": "run-7"}})
    manifest = json.loads((pack / "manifest.json").read_text())
    manifest["scenes"][0] |= {"gender": "mixed"}
    manifest["scenes"][0]["tracks"]["sep"] = {"gain": 2.5}
    (pack / "manifest.json").write_text(json.dumps(manifest))
    with shared_client(pack) as client:
        details = client.post("/api/listening/pack", json={"path": str(pack)}).json()
        assert details["extra"] == {"checkpoints": {"sep": "run-7"}}
        assert details["scenes"][0]["gender"] == "mixed"
        response = client.post("/api/listening/scene", json={"path": str(pack), "scene": 0})
        arrays, header = decode_frame(response.content)
        source, _ = sf.read(pack / "first" / "sep.wav", dtype="int16", always_2d=True)
        assert arrays["audio1"].dtype == np.int16
        np.testing.assert_array_equal(arrays["audio1"], source.T)
        assert [track["extra"] for track in header["tracks"]] == [{}, {"gain": 2.5}]


def test_non_finite_extra_fields_are_sent_as_null(tmp_path, home):
    pack = make_pack(tmp_path / "pack", extra={"pesq": float("nan")})
    manifest = json.loads((pack / "manifest.json").read_text())
    manifest["scenes"][0] |= {"snr": float("inf")}
    manifest["scenes"][0]["tracks"]["sep"] = {"sdr": float("-inf")}
    (pack / "manifest.json").write_text(json.dumps(manifest))

    def reject(token):
        raise ValueError(f"{token} is not JSON")

    with shared_client(pack) as client:
        response = client.post("/api/listening/pack", json={"path": str(pack)})
        assert response.status_code == 200
        assert response.json()["extra"] == {"pesq": None}
        assert response.json()["scenes"][0]["snr"] is None
        frame = client.post("/api/listening/scene", json={"path": str(pack), "scene": 0}).content
        # Browsers reject the NaN and Infinity tokens that Python accepts.
        end = 4 + int.from_bytes(frame[:4], "little")
        header = json.loads(frame[4:end], parse_constant=reject)
        assert header["tracks"][1]["extra"] == {"sdr": None}


@contextlib.contextmanager
def fake_node(body=b"[]", status=200, location=None, pause=0):
    """A registered node that answers every request with the given bytes."""
    hits = []

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            hits.append(self.path)
            self.send_response(status)
            if location:
                self.send_header("Location", location)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            with contextlib.suppress(OSError):
                for i in range(0, len(body), 1000):
                    self.wfile.write(body[i : i + 1000])
                    time.sleep(pause)

        def log_message(self, *args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, args=(0.01,), daemon=True).start()
    try:
        yield f"127.0.0.1:{server.server_port}", hits
    finally:
        server.shutdown()
        server.server_close()


ENTRY = {"root": "/pack", "name": "remote", "node": "other", "modified": 1}


def entry_with(**fields):
    return json.dumps([ENTRY | fields]).encode()


@pytest.mark.parametrize(
    "body",
    [
        b"not json",
        b"[1]",
        b'{"a": 1}',
        b'[{"name": "x"}]',
        entry_with(modified="yesterday"),
        entry_with(modified="1"),
        entry_with(modified=float("nan")),
        entry_with(node={"a": 1}),
        entry_with(root="\ud800"),
        entry_with(name="\ud800"),
        b"[" * 200_000,
    ],
    ids=[
        "text",
        "list of int",
        "object",
        "missing fields",
        "text modified",
        "numeric text modified",
        "nan modified",
        "object node",
        "surrogate root",
        "surrogate name",
        "deep nesting",
    ],
)
def test_malformed_peer_answer_is_one_unreachable_entry(tmp_path, home, body):
    pack = make_pack(tmp_path / "pack")
    with fake_node(body) as (netloc, _):
        link = f"http://{netloc}/#token=t"
        with shared_client(pack, link) as client:
            response = client.get("/api/listening/catalog")
        assert response.status_code == 200
        own, peer = response.json()
        assert own["name"] == "pack"
        assert set(peer) == {"name", "error"} and peer["name"] == netloc and peer["error"]
        with pytest.raises(ValueError, match="Cannot read the listening service"):
            share.register_source(link)


@pytest.mark.parametrize(("limit", "pause"), [("PEER_SECONDS", 0.2), ("PEER_BYTES", 0)])
def test_a_slow_or_endless_peer_answer_is_cut_off(home, monkeypatch, limit, pause):
    monkeypatch.setattr(share, limit, 1)
    with fake_node(b" " * 40_000 + entry_with(), pause=pause) as (netloc, _):
        with shared_client(f"http://{netloc}/#token=t") as client:
            started = time.monotonic()
            [entry] = client.get("/api/listening/catalog").json()
    assert time.monotonic() - started < 4
    assert entry == {"name": netloc, "error": "The answer is too slow or too large"}


def test_only_the_listed_peer_fields_are_passed_on(home):
    with fake_node(entry_with(error="x", secret="y", url="javascript:alert(1)")) as (netloc, _):
        with shared_client(f"http://{netloc}/#token=t") as client:
            [entry] = client.get("/api/listening/catalog").json()
    assert entry == ENTRY | {"url": f"http://{netloc}/#token=t&listen=%2Fpack"}


def test_a_redirecting_peer_is_not_followed(home):
    with fake_node(entry_with()) as (target, hits):
        with fake_node(status=302, location=f"http://{target}/admin") as (netloc, _):
            with shared_client(f"http://{netloc}/#token=t") as client:
                [entry] = client.get("/api/listening/catalog").json()
    assert hits == []
    assert entry["name"] == netloc and "302" in entry["error"]


def test_a_path_that_cannot_name_a_file_is_an_unknown_path(home, web, monkeypatch):
    is_file = Path.is_file

    # Python 3.11 to 3.13 raise here; 3.14 returns False.
    def strict_is_file(path):
        if len(path.name) > 255:
            raise OSError(errno.ENAMETOOLONG, "File name too long", str(path))
        return is_file(path)

    monkeypatch.setattr(Path, "is_file", strict_is_file)
    monkeypatch.setattr(base, "WEB", web)
    client = TestClient(share.create_share_app("local"), raise_server_exceptions=False)
    unknown = client.get("/unknown")
    assert unknown.status_code == 200
    for path in ("a" * 300, "%00"):
        response = client.get(f"/{path}")
        assert (response.status_code, response.content) == (200, unknown.content), path


def test_shared_500_says_nothing_and_the_workbench_keeps_its_body(tmp_path, home, monkeypatch):
    def fail(*args):
        raise TypeError("secret /installation/path")

    monkeypatch.setattr(share, "local_packs", fail)
    monkeypatch.setattr(routes_listening, "catalog", fail)
    share.save_state({"token": "link", "sources": []})
    shared = TestClient(
        share.create_share_app("local"), headers=bearer("link"), raise_server_exceptions=False
    )
    response = shared.get("/api/listening/catalog")
    assert response.status_code == 500
    assert response.json() == {
        "error": "Internal error",
        "detail": "An internal error occurred",
        "traceback": None,
    }
    workbench = TestClient(
        create_app("secret", "cpu"), headers=bearer("secret"), raise_server_exceptions=False
    )
    body = workbench.post("/api/listening/catalog", json={"path": str(tmp_path)}).json()
    assert (body["error"], body["detail"]) == ("TypeError", "secret /installation/path")
    assert "Traceback" in body["traceback"]


def test_unknown_api_path_is_not_the_frontend(home):
    with TestClient(create_app("secret", "cpu"), headers=bearer("secret")) as client:
        assert client.get("/api/unknown").status_code == 404


class Node:
    """One machine's `vsr listen`, driven through the real CLI in its own VSR_HOME."""

    def __init__(self, home, web):
        self.home, self.web, self.port = home, web, free_port()

    def run(self, *args, timeout=90, cwd=None):
        return subprocess.run(
            # -P: like the `vsr` script, do not import from the working directory.
            [sys.executable, "-P", "-c", CLI, str(self.web), "listen", *args],
            env=os.environ | {"VSR_HOME": str(self.home)},
            cwd=cwd,
            capture_output=True,
            text=True,
            timeout=timeout,
        )

    def listen(self, *sources, port=None, cwd=None):
        result = self.run(
            "--host", "127.0.0.1", "--port", str(port or self.port), *sources, cwd=cwd
        )
        assert result.returncode == 0, result.stderr
        [link] = result.stdout.splitlines()
        return link

    def stop(self, timeout=90):
        result = self.run("--stop", timeout=timeout)
        assert result.returncode == 0, result.stderr
        return result.stdout

    def runtime(self):
        return json.loads((self.home / "runtime.json").read_text())

    def catalog(self, token):
        return share.peer_catalog(f"127.0.0.1:{self.port}", token)

    def merged(self, token):
        url = f"http://127.0.0.1:{self.port}/api/listening/catalog"
        query = urllib.request.Request(url, headers=bearer(token))
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(query) as response:
            return json.load(response)


@pytest.fixture
def nodes(tmp_path, web):
    pair = [Node(tmp_path / name, web) for name in ("a", "b")]
    yield pair
    for node in pair:
        node.stop()


def token_of(link):
    return share.link_parts(link)[1]


def test_start_reuse_stop_and_revoke(tmp_path, nodes):
    node, _ = nodes
    pack = make_pack(tmp_path / "local comparison")
    with socket.create_server(("127.0.0.1", 0)) as taken:
        port = str(taken.getsockname()[1])
        result = node.run("--host", "127.0.0.1", "--port", port, str(pack))
        assert result.returncode != 0 and result.stdout == ""
        assert "Address already in use" in result.stderr

    link = node.listen(str(pack / "comparison.toml"))
    token = token_of(link)
    assert link == (
        f"http://127.0.0.1:{node.port}/#token={token}&listen={cli.quote(str(pack), safe='')}"
    )
    runtime = node.runtime()
    assert runtime["host"] == "127.0.0.1" and runtime["token"] != token
    for name in ("share.json", "runtime.json", "server.log"):
        assert (node.home / name).stat().st_mode & 0o777 == 0o600

    # Reused, without a port or with the same one; the added source appears without a restart.
    second = make_pack(tmp_path / "tree" / "second pack")
    reused = node.run("--host", "127.0.0.1", str(second.parent), str(pack))
    assert reused.stdout.strip() == f"http://127.0.0.1:{node.port}/#token={token}"
    assert node.runtime()["pid"] == runtime["pid"]
    assert {e["name"] for e in node.catalog(token)} == {"local comparison", "second pack"}
    state = json.loads((node.home / "share.json").read_text())
    assert state["sources"] == [str(pack), str(second.parent)]
    for flags in (["--port", str(free_port())], ["--port", "0"]):
        other = node.run("--host", "127.0.0.1", *flags)
        assert other.returncode != 0 and "vsr listen --stop" in other.stderr

    node.stop()
    assert not (node.home / "runtime.json").exists()
    with pytest.raises(OSError, match="refused"):
        node.catalog(token)
    assert "not running" in node.stop()

    assert token_of(node.listen()) == token
    (node.home / "share.json").unlink()
    with pytest.raises(OSError, match="401"):
        node.catalog(token)
    renewed = token_of(node.listen(str(pack)))
    assert renewed != token and [e["name"] for e in node.catalog(renewed)] == ["local comparison"]


def test_peer_catalogs_merge_without_recursion_and_report_offline_nodes(tmp_path, nodes):
    a, b = nodes
    first = make_pack(tmp_path / "older")
    second = make_pack(tmp_path / "newer")
    os.utime(first / "comparison.toml", (1000, 1000))
    link_a = a.listen(str(first))
    token_a = token_of(link_a)
    token_b = token_of(b.listen(str(second), link_a))
    a.listen(f"http://127.0.0.1:{b.port}/#token={token_b}&listen=ignored")

    state = json.loads((a.home / "share.json").read_text())
    assert state["sources"][1] == f"http://127.0.0.1:{b.port}/#token={token_b}"
    listed = a.merged(token_a)
    assert [(e["name"], "url" in e) for e in listed] == [("newer", True), ("older", False)]
    assert listed[0]["url"] == (
        f"http://127.0.0.1:{b.port}/#token={token_b}&listen={cli.quote(str(second), safe='')}"
    )
    assert [e["name"] for e in b.merged(token_b)] == ["newer", "older"]
    assert [e["name"] for e in a.catalog(token_a)] == ["older"]

    wrong = a.run("--host", "127.0.0.1", f"http://127.0.0.1:{b.port}/#token=wrong")
    assert wrong.returncode != 0 and "401" in wrong.stderr and wrong.stdout == ""
    b.stop()
    listed = a.merged(token_a)
    assert [e["name"] for e in listed] == ["older", f"127.0.0.1:{b.port}"]
    assert listed[1]["error"]
    gone = a.run("--host", "127.0.0.1", f"http://127.0.0.1:{b.port}/#token={token_b}")
    assert gone.returncode != 0 and "Cannot read the listening service" in gone.stderr


def test_a_newer_link_of_a_node_replaces_the_old_one(tmp_path, nodes):
    a, b = nodes
    pack = make_pack(tmp_path / "pack")
    a.listen(b.listen(str(pack)))
    b.stop()
    (b.home / "share.json").unlink()
    link = b.listen(str(pack))
    token = token_of(a.listen(link))
    state = json.loads((a.home / "share.json").read_text())
    assert state["sources"] == [f"http://127.0.0.1:{b.port}/#token={token_of(link)}"]
    assert [e["name"] for e in a.merged(token)] == ["pack"]


def test_service_does_not_import_from_the_working_directory(tmp_path, nodes):
    node, _ = nodes
    (tmp_path / "soundfile.py").write_text("raise SystemExit('shadowed')\n")
    node.listen(cwd=tmp_path)


def test_stop_does_not_wait_for_a_stalled_client(tmp_path, nodes):
    node, _ = nodes
    pack = make_pack(tmp_path / "pack")
    # Large enough that the answer cannot sit in socket buffers.
    for name in ("ref", "sep"):
        silence = np.zeros((48000 * 60, 2), np.int16)
        sf.write(pack / "first" / f"{name}.wav", silence, 48000, subtype="PCM_16")
    token = token_of(node.listen(str(pack)))
    body = json.dumps({"path": str(pack), "scene": 0})
    query = (
        "POST /api/listening/scene HTTP/1.1\r\nHost: test\r\n"
        f"Authorization: Bearer {token}\r\nContent-Type: application/json\r\n"
        f"Content-Length: {len(body)}\r\n\r\n{body}"
    )
    with socket.create_connection(("127.0.0.1", node.port), timeout=30) as client:
        client.sendall(query.encode())
        assert client.recv(12) == b"HTTP/1.1 200"
        node.stop(timeout=30)

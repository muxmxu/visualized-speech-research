import pytest
from fastapi.testclient import TestClient

from vsr.server.app import create_app


def test_console_needs_explicit_start_and_private_local_capability(tmp_path, monkeypatch):
    monkeypatch.setenv("VSR_HOME", str(tmp_path))
    url = "http://127.0.0.1:8871"
    headers = {"Authorization": "Bearer secret", "Origin": url}
    route = "/api/console"
    script = {"source": "x = 21\nx * 2"}
    with TestClient(create_app("secret", "cpu"), headers=headers) as client:
        assert client.get(route).status_code == 404
        assert client.post(route, json=script).status_code == 405
        assert not any(r.path == route for r in client.app.routes)
    pytest.importorskip("IPython", reason="the local console requires the console extra")
    app = create_app("secret", "cpu", console=("private", 8871))
    with TestClient(app, base_url=url, client=("127.0.0.1", 1234), headers=headers) as client:
        assert client.post(route, json=script).status_code == 403
        client.headers["X-VSR-Console"] = "private"
        for key, value in [
            ("Origin", "http://bad.local"),
            ("Host", "bad.local"),
            ("Authorization", "Bearer private"),
        ]:
            assert client.post(route, json=script, headers={key: value}).status_code in (401, 403)
        assert client.post(route, json=script).json()["output"].strip() == "Out[1]: 42"
        assert "ZeroDivisionError" in client.post(route, json={"source": "1/0"}).json()["output"]
        assert client.post(route, json={"source": "print(x)"}).json()["output"] == "21\n"
        client.delete(route).raise_for_status()
        assert "NameError" in client.post(route, json={"source": "x"}).json()["output"]


def test_console_starts_without_overwriting_existing_runtime(tmp_path, monkeypatch):
    import sys

    from vsr import cli

    pytest.importorskip("IPython", reason="requires the console extra")
    monkeypatch.setenv("VSR_HOME", str(tmp_path))
    monkeypatch.setattr(cli, "running", lambda: {"pid": 123})
    monkeypatch.setattr(sys, "argv", ["vsr", "console"])
    started = []
    monkeypatch.setattr(cli, "serve", lambda *args, **kwargs: started.append(cli.home()))
    cli.main()
    assert len(started) == 1
    assert started[0].parent == tmp_path

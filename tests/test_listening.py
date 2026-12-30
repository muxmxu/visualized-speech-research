import hashlib
import json
import sys
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient

from vsr import cli
from vsr.dsp.listening import envelope, listening_spectra
from vsr.frame import decode_frame
from vsr.server.app import create_app

AUTH = {"Authorization": "Bearer secret"}


@pytest.fixture
def pack(tmp_path, monkeypatch):
    monkeypatch.setenv("VSR_HOME", str(tmp_path / "home"))
    root = tmp_path / "local comparison"
    root.mkdir()
    (root / "comparison.toml").write_text(
        """
[[conditions]]
id = "ref"
label = "Reference"
note = "参考录音"
[[conditions]]
id = "sep"
label = "Separated voice"
note = "没有变声"
""",
        encoding="utf-8",
    )
    scenes = []
    for folder in ("second", "first"):
        (root / folder).mkdir()
        for file in ("very_long_original_name.wav", "sep.wav"):
            sf.write(root / folder / file, np.zeros((800, 2), np.float32), 8000)
        scenes.append(
            {
                "dir": folder,
                "files": {"sep": "1" * 64, "ref": {"path": "/remote/very_long_original_name.wav"}},
            }
        )
    (root / "manifest.json").write_text(json.dumps({"scenes": scenes}))
    (root / "index.html").write_text("<!doctype html>\n<!-- research-listening:generated -->\n")
    return root


def test_local_file_alias_does_not_rename_source_or_change_audio(pack):
    source = pack / "first" / "sep.wav"
    unlisted = pack / "first" / "other.wav"
    unlisted.write_bytes(source.read_bytes())
    with TestClient(create_app("secret", "cpu"), headers=AUTH) as client:
        result = client.post("/api/open", json={"paths": [str(source), str(unlisted)]})
        alias, other = result.json()["lanes"]
        assert alias["name"] == "Separated voice" and alias["listening_note"] == "没有变声"
        assert not alias["solo"]
        assert other["name"] == unlisted.name and "listening_note" not in other
        renamed = client.patch(f"/api/lanes/{alias['id']}", json={"name": "A"}).json()
        assert renamed["name"] == "A" and renamed["source"] == str(source)
        assert not renamed["dirty"] and renamed["listening_note"] == "没有变声"
        assert source.exists()
        upload = client.post("/api/upload?name=sep.wav", content=source.read_bytes())
        assert upload.json()["lanes"][0]["name"] == "sep.wav"


def test_listening_page_opens_both_and_only_the_first_scene(pack, monkeypatch):
    cli.home().mkdir()
    (cli.home() / "config.toml").write_text("port = 0\n")
    opened = []
    loaded = []

    def capture(app, **kwargs):
        loaded.extend(lane.metadata() for lane in app.state.session.lanes)

    monkeypatch.setattr(cli.uvicorn, "run", capture)
    monkeypatch.setattr(cli.webbrowser, "open", lambda url, new=0: opened.append(url))
    page = pack / "index.html"
    monkeypatch.setattr(sys, "argv", ["vsr", "--device", "cpu", str(page)])
    cli.main()
    assert len(opened) == 2
    assert opened[0] == page.as_uri()
    assert opened[1].startswith("http://127.0.0.1:") and "?token=" in opened[1]
    assert [lane["name"] for lane in loaded] == ["Reference", "Separated voice"]
    assert [lane["solo"] for lane in loaded] == [True, False]
    assert {Path(lane["source"]).parent for lane in loaded} == {pack / "second"}


def test_switch_scene_preserves_other_lanes_and_solos_only_new_reference(pack):
    with TestClient(
        create_app("secret", "cpu", [str(pack / "comparison.toml")]), headers=AUTH
    ) as client:
        initial = client.get("/api/session").json()["lanes"]
        source = str(pack / "first")
        opened = client.post("/api/open", json={"paths": [source]}).json()["lanes"]
        assert [lane["name"] for lane in opened] == ["Reference", "Separated voice"]
        current = client.get("/api/session").json()["lanes"]
        assert {lane["id"] for lane in initial} <= {lane["id"] for lane in current}
        assert [lane["source"] for lane in current if lane["solo"]] == [
            str(pack / "first/very_long_original_name.wav")
        ]


@pytest.mark.parametrize("failure", ["missing", "duplicate", "escape", "symlink", "unknown"])
def test_invalid_scene_never_publishes_partial_lanes(pack, failure):
    manifest = pack / "manifest.json"
    data = json.loads(manifest.read_text())
    scene = data["scenes"][0]
    if failure == "missing":
        scene["files"]["sep"] = {"file": "missing.wav"}
    elif failure == "duplicate":
        scene["files"]["sep"] = {"file": "very_long_original_name.wav"}
    elif failure == "escape":
        scene["dir"] = "../first"
    elif failure == "symlink":
        (pack / "second/link.wav").symlink_to(pack / "first/sep.wav")
        scene["files"]["sep"] = {"file": "link.wav"}
    else:
        scene["files"]["bad"] = scene["files"].pop("sep")
    manifest.write_text(json.dumps(data))
    with TestClient(create_app("secret", "cpu"), headers=AUTH) as client:
        result = client.post("/api/open", json={"paths": [str(pack / "comparison.toml")]})
        assert result.status_code == 422
        assert result.json()["detail"]
        assert client.get("/api/session").json()["lanes"] == []


def test_separate_local_track_trees_for_the_same_scene(pack):
    manifest = pack / "manifest.json"
    tracks = {}
    for key, tree in [("ref", "originals"), ("sep", "outputs")]:
        dest = pack / tree / "test" / "a" / "sample" / "voice.wav"
        dest.parent.mkdir(parents=True)
        dest.write_bytes((pack / "first" / "sep.wav").read_bytes())
        tracks[key] = {"file": dest.relative_to(pack).as_posix()}
    manifest.write_text(json.dumps({"scenes": [{"dir": "a/sample", "tracks": tracks}]}))
    with TestClient(create_app("secret", "cpu"), headers=AUTH) as client:
        result = client.post("/api/open", json={"paths": [str(pack / "comparison.toml")]})
        assert result.status_code == 200
        assert [lane["source"] for lane in result.json()["lanes"]] == [
            str(pack / item["file"]) for item in tracks.values()
        ]
        single = client.post("/api/open", json={"paths": [str(dest)]})
        assert single.json()["lanes"][0]["name"] == "Separated voice"


def test_project_renderer_and_non_generated_html(pack):
    page = pack / "compare.html"
    page.write_text("<!doctype html>\n<!-- listening-page:generated -->\n")
    assert cli.listening_page([page]) == page
    page.write_text("<!doctype html>\n<title>Other document</title>")
    with pytest.raises(ValueError, match="generated"):
        cli.listening_page([page])


def test_scene_levels_share_scale_and_preserve_stereo_and_dc():
    sr = 8000
    t = np.arange(sr) / sr
    sine = np.sin(2 * np.pi * 1000 * t).astype(np.float32)
    track = np.stack([0.5 * sine, 0.05 * sine])
    dc = np.full((1, sr), 0.25, dtype=np.float32)
    overview = envelope(track)
    assert overview.shape == (1200,)
    np.testing.assert_allclose(overview, 0.5, atol=1e-6)
    np.testing.assert_array_equal(envelope(np.array([[0.0, 0.1], [-0.2, 0.0]])), [0.2, 0.1])
    grids, high = listening_spectra([(track, sr), (dc, sr)])
    assert high == 0
    assert grids["0"].shape == (2, 129, 126)
    assert np.argmax(grids["0"][0, :, 10]) == 32
    observed = np.array([*grids["0"][:, 32, 10], grids["1"][0, 0, 10]])
    np.testing.assert_allclose(
        high - 80 + observed.astype(float) * (80 / 255),
        20 * np.log10([0.5, 0.05, 0.25]),
        atol=80 / 255,
    )


def test_listening_api_is_read_only_until_explicit_import(pack):
    manifest = pack / "manifest.json"
    contents = json.loads(manifest.read_text())
    tracks = contents["scenes"][0]["files"]
    path = pack / "second" / "sep.wav"
    sf.write(path, np.full(1600, -0.125, np.float32), 16000)
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    tracks["sep"] = {"sha256": digest, "channels": 1, "sample_rate": 16000, "frames": 1600}
    manifest.write_text(json.dumps(contents))
    root = {"path": str(pack)}
    scene = {**root, "scene": 0}
    with TestClient(create_app("secret", "cpu")) as client:
        assert client.post("/api/listening/scene", json=scene).status_code == 401
        client.headers.update(AUTH)
        choices = client.post("/api/listening/catalog", json={"path": str(pack.parent)})
        assert choices.json() == [{"root": str(pack), "name": pack.name}]
        details = client.post("/api/listening/pack", json=root).json()
        assert [s["dir"] for s in details["scenes"]] == ["second", "first"]
        assert [c["id"] for c in details["config"]["conditions"]] == ["ref", "sep"]
        arrays, header = decode_frame(client.post("/api/listening/scene", json=scene).content)
        assert arrays["audio0"].shape == (2, 800)
        assert arrays["audio1"].shape == (1, 1600)
        np.testing.assert_array_equal(arrays["audio1"], -0.125 * 32768)
        assert header["tracks"][1]["sha256"] == digest
        grids, _ = decode_frame(client.post("/api/listening/spectra", json=scene).content)
        assert grids["0"].shape[0] == 2 and grids["1"].shape[0] == 1
        assert client.get("/api/session").json()["lanes"] == []
        for indices in [[2], [0, 0]]:
            result = client.post("/api/listening/edit", json={**scene, "indices": indices})
            assert result.status_code == 422
        result = client.post("/api/listening/edit", json={**scene, "indices": [1, 0]})
        a, b = result.json()["lanes"]
        assert a["name"] == "Separated voice" and a["solo"] and not b["solo"]
        assert a["source"] == str(path)
        save = f"/api/lanes/{a['id']}/save"
        assert client.post(save, json={"subtype": "PCM_16"}).status_code == 400
        copy = pack.parent / "copy.wav"
        response = client.post(save, json={"path": str(copy), "subtype": "PCM_16"})
        assert response.status_code == 200
        assert sf.info(copy).frames == 1600


def test_return_from_listening_preserves_edits_and_focuses_requested_sources(pack):
    manifest = pack / "manifest.json"
    contents = json.loads(manifest.read_text())
    contents["scenes"][0]["files"]["sep"] = {"file": "sep.wav"}
    manifest.write_text(json.dumps(contents))
    with TestClient(create_app("secret", "cpu"), headers=AUTH) as client:

        def enter(scene, *indices):
            result = client.post(
                "/api/listening/edit", json={"path": str(pack), "scene": scene, "indices": indices}
            )
            assert result.status_code == 200, result.text
            return result.json()["lanes"]

        [original] = enter(0, 0)
        url = f"/api/lanes/{original['id']}"
        client.patch(url, json={"name": "My edit", "mute": True, "offset": 0.25})
        response = client.post(url + "/edit", json={"op": "gain", "params": {"gain_db": -3}})
        assert response.status_code == 200, response.text
        [other] = enter(1, 0)
        [restored] = enter(0, 0)
        assert restored["id"] == original["id"] and restored["dirty"]
        assert restored["offset"] == 0.25 and restored["name"] == "My edit"
        assert restored["solo"] and not restored["mute"]
        [first, second] = enter(0, 1, 0)
        assert first["solo"] and not second["solo"]
        assert second["id"] == original["id"]
        lanes = client.get("/api/session").json()["lanes"]
        assert [lane["id"] for lane in lanes] == [first["id"], original["id"], other["id"]]
        assert not lanes[-1]["solo"]
        assert client.post(url + "/undo").status_code == 200


@pytest.mark.parametrize("mismatch", ["sha256", "channels", "frames", "sample_rate"])
def test_mismatched_file_refused_before_listening_or_edit(pack, mismatch):
    manifest = pack / "manifest.json"
    contents = json.loads(manifest.read_text())
    contents["scenes"][0]["files"]["sep"] = {mismatch: "0" * 64 if mismatch == "sha256" else 1}
    manifest.write_text(json.dumps(contents))
    scene = {"path": str(pack), "scene": 0}
    with TestClient(create_app("secret", "cpu"), headers=AUTH) as client:
        assert client.post("/api/listening/scene", json=scene).status_code == 422
        result = client.post("/api/listening/edit", json={**scene, "indices": [0, 1]})
        assert result.status_code == 422
        assert client.get("/api/session").json()["lanes"] == []


def test_listen_launch_uses_separate_workspace_and_an_encoded_path(pack, monkeypatch):
    monkeypatch.delenv("VSR_HOME")
    monkeypatch.setenv("HOME", str(pack.parent))
    monkeypatch.setattr(sys, "argv", ["vsr", "listen", str(pack)])
    opened = []
    monkeypatch.setattr(cli.webbrowser, "open", lambda url: opened.append(url))
    monkeypatch.setattr(cli.uvicorn, "run", lambda app, **kwargs: None)
    cli.main()
    assert cli.home() == pack.parent / ".vsr" / "listening"
    assert opened[0].endswith("#listen=" + cli.quote(str(pack), safe=""))
    assert "local%20comparison" in opened[0]


def test_manifest_only_catalog_and_playback_use_local_scene_files(pack):
    (pack / "comparison.toml").unlink()
    manifest = pack / "manifest.json"
    manifest.write_text(
        json.dumps(
            {
                "scenes": [
                    {
                        "dir": folder,
                        "files": {
                            "reference": {
                                "path": "original/collection/"
                                + folder
                                + "/very_long_original_name.wav"
                            },
                            "sep": {"file": "sep.wav"},
                        },
                    }
                    for folder in ["second", "first"]
                ]
            }
        )
    )
    with TestClient(create_app("secret", "cpu"), headers=AUTH) as client:

        def post(endpoint, path, **data):
            response = client.post("/api/listening/" + endpoint, json={"path": str(path), **data})
            assert response.status_code == 200, response.text
            return response

        [choice] = post("catalog", pack.parent).json()
        assert choice["root"] == str(pack)
        [choice] = post("catalog", pack / "first" / "sep.wav").json()
        assert choice["scene"] == 1 and choice["condition"] == 1
        config = post("pack", pack).json()["config"]
        assert [item["label"] for item in config["conditions"]] == ["reference", "sep"]
        _, header = decode_frame(post("scene", pack, scene=1).content)
        assert [t["file"] for t in header["tracks"]] == [
            "first/very_long_original_name.wav",
            "first/sep.wav",
        ]
        assert not (pack / "comparison.toml").exists()
        assert client.get("/api/session").json()["lanes"] == []


def test_launch_directory_pack_and_metadata_without_importing_lanes(pack, monkeypatch):
    ordinary = pack.parent / "not a listening pack #1"
    ordinary.mkdir()
    (ordinary / "manifest.json").write_text('{"icons": []}')
    runtime = {"port": 12345, "token": "secret"}
    monkeypatch.setattr(cli, "running", lambda: runtime)
    opened = []
    monkeypatch.setattr(cli.webbrowser, "open", lambda url: opened.append(url))
    monkeypatch.setattr(cli, "request", lambda *args: pytest.fail(str(args)))
    for target in (pack, pack / "manifest.json", pack / "comparison.toml", pack.parent, ordinary):
        monkeypatch.setattr(sys, "argv", ["vsr", str(target)])
        cli.main()
        mode = "dir" if target == ordinary else "listen"
        assert opened.pop().endswith(f"#{mode}=" + cli.quote(str(target), safe=""))


def test_serve_with_pack_prints_direct_url(pack, monkeypatch, capsys):
    monkeypatch.setattr(cli.uvicorn, "run", lambda app, **kwargs: None)
    monkeypatch.setattr(sys, "argv", ["vsr", "serve", str(pack), "--port", "0", "--no-browser"])
    cli.main()
    assert capsys.readouterr().out.strip().endswith("#listen=" + cli.quote(str(pack), safe=""))

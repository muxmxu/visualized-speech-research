import json

import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient

from vsr.dsp.arrivals import estimate_arrivals, image_arrivals
from vsr.server.app import create_app


def test_signed_peaks_use_a_shared_level_reference_and_keep_boundary_samples():
    signal = np.zeros(101)
    signal[[0, 3, 5, 40, 70, 100]] = [-0.5, 0.2, -0.08, 0.05, 0.0001, -0.01]
    result = estimate_arrivals(signal, 10000, 1.0, -40, 1)
    assert result["anchor"] == 0
    assert [p["sample"] for p in result["peaks"]] == [0, 40, 100]
    assert [p["value"] for p in result["peaks"]] == [-0.5, 0.05, -0.01]
    assert [p["db"] for p in result["peaks"]] == pytest.approx([-6.0206, -26.0206, -40])
    assert estimate_arrivals(np.zeros(10), 8000, 0, -40, 1)["peaks"] == []


def test_arrivals_do_not_count_sidelobes_as_separate_reflections():
    n = np.arange(512)
    h = np.sinc(n - 162.85) + 0.1 * np.sinc(n - 267.17)
    response = estimate_arrivals(h, 22050, abs(h).max(), -40, 1)
    assert [p["sample"] for p in response["peaks"]] == [163, 267]
    assert response["anchor"] == 163


def test_image_arrivals_use_propagation_distance_and_fixed_latency():
    # The source and microphone differ by 3 m horizontally. The floor image is 5 m away.
    result = image_arrivals([10, 8, 6], [1, 2, 2], [[4, 2, 2]], 0, 0.5, 340, 48000, 1.25)
    by_name = {p["path"]: p for p in result["peaks"]}
    assert len(by_name) == 7
    assert result["anchor"] == pytest.approx(3 / 340 * 48000 + 60)
    assert by_name["Floor"]["sample"] == pytest.approx(5 / 340 * 48000 + 60)
    assert by_name["Floor"]["db"] == pytest.approx(20 * np.log10(0.5 * 3 / 5))


def test_arrivals_api_checks_geometry_and_uses_current_lane(tmp_path, monkeypatch):
    monkeypatch.setenv("VSR_HOME", str(tmp_path / "state"))
    path = tmp_path / "rir.wav"
    data = np.zeros((200, 2))
    data[5, 0] = 1
    data[11, 1] = -0.5
    sf.write(path, data, 16000, subtype="FLOAT")
    url = "/api/rir/arrivals"
    with TestClient(create_app("secret", "cpu")) as client:
        assert client.post(url, json={}).status_code == 401
        client.headers["Authorization"] = "Bearer secret"
        lane = client.post("/api/open", json={"paths": [str(path)]}).json()["lanes"][0]
        request = {"lanes": [lane["id"]], "channel": 1}
        result = client.post(url, json=request).json()
        assert result["tracks"][0]["anchor"] == 11
        assert result["tracks"][0]["peaks"][0]["db"] == pytest.approx(-6.0206)
        assert result["geometry"] is None
        assert client.post(url, json={**request, "channel": 2}).status_code == 422
        geometry = {
            "room_m": [4, 5, 6],
            "source_m": [2, 2, 2],
            "mics_m": [[1, 1, 1], [3, 3, 3]],
            "reflection": 0.16,
            "sr": 22050,
        }
        request["geometry"] = json.dumps(geometry)
        response = client.post(url, json=request)
        assert len(response.json()["geometry"]["peaks"]) == 7
        request["geometry"] = json.dumps({**geometry, "source_m": [2, 2, 8]})
        assert client.post(url, json=request).status_code == 422


def test_display_broadcasts_selected_lane_order_and_rejects_partial_input(tmp_path, monkeypatch):
    from vsr.frame import encode_frame

    monkeypatch.setenv("VSR_HOME", str(tmp_path))
    headers = {"Authorization": "Bearer secret"}
    with TestClient(create_app("secret", "cpu"), headers=headers) as client:
        with client.websocket_connect("/ws?token=secret") as ws:
            params = {"sr": 8000, "channel": 0, "view": "arrivals"}
            audio = np.zeros((1, 100), dtype=np.float32)
            bad = encode_frame({"GT": audio, "Pred": audio[0]}, params)
            assert client.post("/api/rir/display", content=bad).status_code == 422
            assert client.get("/api/session").json()["lanes"] == []
            data = encode_frame({"GT": audio, "Pred": audio}, params)
            ids = client.post("/api/rir/display", content=data).json()["lanes"]
            assert ws.receive_json() == {"type": "lanes_changed"}
            assert ws.receive_json()["lanes"] == ids
            request = encode_frame({}, {"channel": 0, "view": "stft", "lanes": ids[::-1]})
            client.post("/api/rir/display", content=request).raise_for_status()
            msg = ws.receive_json()
            assert (msg["type"], msg["lanes"], msg["view"]) == ("rir_display", ids[::-1], "stft")

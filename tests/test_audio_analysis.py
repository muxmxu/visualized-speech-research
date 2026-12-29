"""Numerical and HTTP checks for single-file analysis and local edits."""

import json

import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient
from scipy import signal

from vsr.dsp.analysis import diagnostics, levels, loudness, peak_note, phase
from vsr.dsp.equalizer import sections
from vsr.frame import decode_frame
from vsr.server.app import create_app
from vsr.server.routes_analysis import Band

BAND = {"kind": "peak", "hz": 1000, "gain_db": -12, "q": 6}


@pytest.mark.parametrize("sr", [16000, 48000])
def test_loudness_against_ebu_two_level_sine(sr):
    t = np.arange(sr * 8) / sr
    x = 0.1 * np.sin(2 * np.pi * 997 * t)
    x[4 * sr :] *= 10 ** (-10 / 20)
    result, _, data = loudness(x[None], sr)
    # Independent reference: ffmpeg ebur128, 997 Hz at -20 then -30 dBFS.
    assert result["Integrated (LUFS)"] == pytest.approx(-25.6, abs=0.1)
    assert result["LRA (LU)"] == pytest.approx(10, abs=0.1)
    assert result["True peak (dBTP, 4×)"] == pytest.approx(-20, abs=0.05)
    assert data["Short-term"][26] == pytest.approx(-23.01, abs=0.1)
    assert np.isnan(data["Short-term"][:26]).all()
    assert loudness(np.zeros((1, 100)), sr)[0]["Integrated (LUFS)"] is None


def test_stats_locations_histogram_phase_and_note():
    x = np.tile([-0.5, 0.5], 50)
    stats, locations, data = levels(x, 1000, 20, False)
    assert stats["PCM bits (est.)"] == 2
    assert stats["Total RMS (dB)"] == pytest.approx(-6.0206, abs=0.0001)
    assert stats["DC (%)"] == 0 and locations["Maximum"] == 1
    assert data["Windows (%)"].sum() == pytest.approx(100)
    assert levels(x, 1000, 20, True)[0]["Total RMS (dB)"] == pytest.approx(-3.0103, abs=0.0001)
    assert phase(x, -x, 1000, 10)[0]["Correlation"] == pytest.approx(-1)
    assert phase(x, x * 0, 1000, 10)[0]["Correlation"] is None
    assert (
        peak_note(np.arange(0, 881, 220), np.array([-90, -80, 0, -80, -90])) == "440.0 Hz · A4 +0 ¢"
    )


def test_detect_impulse_silence_and_clipping():
    x = np.zeros(8000, dtype=np.float32)
    x[2000:2200] = 1
    x[4400] = 0.6
    counts, _, data = diagnostics(x, 8000, -50, 120, 8)
    assert counts == {"Silence": 3, "Clip": 1, "Click": 1}
    events = data["events"]
    np.testing.assert_allclose(events[events[:, 2] == 0], [[0.25, 0.275, 0]])
    assert events[events[:, 2] == 1, 0] == pytest.approx(0.55)


@pytest.mark.parametrize(
    "kind,expected",
    [
        ("peak", -12),
        ("notch", None),
        ("highpass", -3.0103),
        ("lowpass", -3.0103),
        ("high_shelf", -6),
        ("low_shelf", -6),
        ("bandpass", 0),
    ],
)
def test_eq_center(kind, expected):
    sos = sections([Band(**(BAND | {"kind": kind, "q": 2**-0.5}))], 16000)
    _, response = signal.freqz(sos[0, :3], sos[0, 3:], worN=[1000.0], fs=16000)
    if expected is None:
        assert abs(response[0]) < 1e-10
    else:
        assert 20 * np.log10(abs(response[0])) == pytest.approx(expected, abs=0.0001)


@pytest.fixture
def stereo(tmp_path, monkeypatch):
    monkeypatch.setenv("VSR_HOME", str(tmp_path / "home"))
    t = np.arange(32000) / 16000
    x = (0.25 * np.sin(2 * np.pi * 1000 * t) + 0.125 * np.sin(2 * np.pi * 3000 * t)).astype(
        np.float32
    )
    audio = np.stack([x, -x])
    path = tmp_path / "test.wav"
    sf.write(path, audio.T, 16000, subtype="FLOAT")
    with TestClient(create_app("test", "cpu"), headers={"Authorization": "Bearer test"}) as client:
        lane = client.post("/api/open", json={"paths": [str(path)]}).json()["lanes"][0]
        url = "/api/lanes/" + lane["id"]
        client.patch(url, json={"offset": 2})
        yield client, url, audio


def test_analyze_and_eq_preview_does_not_mutate(stereo):
    client, url, x = stereo
    region = {"t0": 2.25, "t1": 3.75, "channel": 1}
    for kind in ("levels", "phase", "loudness", "diagnostics", "eq"):
        spec = region | {"kind": kind, "compare": 0}
        if kind == "eq":
            spec["bands"] = [BAND]
        result = client.post(url + "/analysis", json=spec)
        assert result.status_code == 200, result.text[:100]
        data, meta = decode_frame(result.content)
        assert meta["origin"] == 2.25
        if kind == "phase":
            np.testing.assert_allclose(data["Correlation"], -1, atol=1e-6)
        if kind == "eq":
            assert data["Gain"][data["x"] == 1000] == pytest.approx(-12, abs=0.001)
    query = {"t0": 2, "t1": 4, "sr": 16000}

    def read(params):
        return decode_frame(client.get(url + "/pcm", params=params).content)[0]

    eq = json.dumps(region | {"bands": [BAND]})
    wet = read(query | {"eq": eq})
    np.testing.assert_array_equal(read(query), x)
    np.testing.assert_array_equal(wet[0], x[0])
    np.testing.assert_array_equal(wet[1, :4000], x[1, :4000])
    np.testing.assert_array_equal(wet[1, 28000:], x[1, 28000:])
    central = abs(np.fft.rfft(wet[1, 8000:24000])) / 8000
    assert 20 * np.log10(central[1000] / 0.25) == pytest.approx(-12, abs=0.001)
    assert client.post(
        url + "/edit", json=region | {"op": "equalize", "params": {"bands": [BAND]}}
    ).is_success
    np.testing.assert_array_equal(read(query), wet)
    client.post(url + "/undo")
    np.testing.assert_array_equal(read(query), x)
    assert client.get(url + "/pcm", params=query | {"eq": "{}"}).status_code == 422
    assert (
        client.post(url + "/analysis", json=region | {"kind": "phase", "compare": 1}).status_code
        == 422
    )


@pytest.mark.parametrize("scale,radius", [("linear", 180), ("log", 0.16)])
def test_brush_one_undo_absolute_channel_and_continuous_stroke(stereo, scale, radius):
    client, url, x = stereo
    brush = {
        "points": [[2.3, 1000], [3.7, 1000]],
        "radius_s": 0.04,
        "radius_y": radius,
        "scale": scale,
    }
    params = {
        "n_fft": 512,
        "win_length": 512,
        "window": "hann",
        "window_param": 0,
        "gain_db": "-inf",
        "f_lo": 0,
        "f_hi": 8000,
        "brush": brush,
    }
    request = {"op": "spectral_attenuate", "t0": 2.26, "t1": 3.74, "channel": 0, "params": params}
    assert client.post(url + "/edit", json=request).is_success

    def read():
        return decode_frame(
            client.get(url + "/pcm", params={"t0": 2, "t1": 4, "sr": 16000}).content
        )[0]

    edited = read()
    np.testing.assert_array_equal(edited[1], x[1])
    np.testing.assert_array_equal(edited[0, :2000], x[0, :2000])
    spectrum = abs(np.fft.rfft(edited[0, 8000:24000])) / 8000
    assert spectrum[1000] < 1e-5
    assert spectrum[3000] == pytest.approx(0.125, abs=1e-5)
    client.post(url + "/undo")
    np.testing.assert_array_equal(read(), x)


@pytest.mark.parametrize("sample", [0, 11761, 31999])
def test_short_frame_at_project_position(stereo, sample):
    client, url, audio = stereo
    start = 2 + sample / 16000
    response = client.post(
        url + "/spectrum",
        json={
            "method": "frame",
            "t0": start,
            "t1": start + 1 / 16000,
            "channel": 0,
            "n_fft": 1024,
            "win_length": 512,
            "window": "hann",
            "hop": 128,
            "window_param": 0,
            "unit": "dbfs",
            "stats": ["mean"],
            "active_only": False,
        },
    )
    data, meta = decode_frame(response.content)
    x = np.pad(audio[0], 256)[sample : sample + 512]
    window = signal.windows.hann(512, sym=False)
    expected = 20 * np.log10(2 * abs(np.fft.rfft(x * window, 1024)[64]) / window.sum())
    assert data["values"][0, 64] == pytest.approx(expected, abs=0.001)
    # The asymmetric half-window at either edge shifts the interpolated peak.
    neighborhood = 20 * np.log10(abs(np.fft.rfft(x * window, 1024)[63:66]))
    hz = np.fft.rfftfreq(1024, 1 / 16000)[63:66]
    a, b, _ = np.polyfit(hz, neighborhood, 2)
    assert meta["peak"].split(" Hz")[0] == f"{-b / (2 * a):.1f}"

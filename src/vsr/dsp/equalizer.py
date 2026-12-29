"""Selection-local second order sections from the Audio EQ Cookbook."""

import math

import numpy as np
from scipy import signal


def sections(bands, sr):
    rows = []
    for band in bands:
        w = 2 * math.pi * band.hz / sr
        c = math.cos(w)
        alpha = math.sin(w) / (2 * band.q)
        a = 10 ** (band.gain_db / 40)
        denominator = [1 + alpha, -2 * c, 1 - alpha]
        if band.kind == "peak":
            numerator = [1 + alpha * a, -2 * c, 1 - alpha * a]
            denominator = [1 + alpha / a, -2 * c, 1 - alpha / a]
        elif band.kind in {"high_shelf", "low_shelf"}:
            sign = 1 if band.kind == "high_shelf" else -1
            p, m, r = a + 1, a - 1, 2 * math.sqrt(a) * alpha
            numerator = a * np.array(
                [p + sign * m * c + r, -2 * (sign * m + p * c), p + sign * m * c - r]
            )
            denominator = [p - sign * m * c + r, 2 * (sign * m - p * c), p - sign * m * c - r]
        else:
            numerator = {
                "notch": [1, -2 * c, 1],
                "lowpass": [(1 - c) / 2, 1 - c, (1 - c) / 2],
                "highpass": [(1 + c) / 2, -1 - c, (1 + c) / 2],
                "bandpass": [alpha, 0, -alpha],
            }[band.kind]
        rows.append(np.r_[numerator, denominator] / denominator[0])
    return np.array(rows)


def response(bands, sr):
    f = np.unique(np.r_[np.geomspace(min(10, sr / 100), sr / 2, 800), [b.hz for b in bands]])
    _, h = signal.freqz_sos(sections(bands, sr), worN=f, fs=sr)
    return {"x": f, "Gain": 20 * np.log10(np.maximum(abs(h), 1e-10))}


def equalize(x, sr, bands):
    filtered = signal.sosfilt(sections(bands, sr), x)
    fade = min(round(sr * 0.005), x.shape[-1] // 2)
    if fade:
        ramp = (1 - np.cos(np.arange(fade) * np.pi / fade)) / 2
        filtered[..., :fade] = x[..., :fade] + ramp * (filtered[..., :fade] - x[..., :fade])
        filtered[..., -fade:] = x[..., -fade:] + ramp[::-1] * (
            filtered[..., -fade:] - x[..., -fade:]
        )
    return filtered.astype(np.float32)

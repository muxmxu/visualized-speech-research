"""Full-scene overviews for the listening player."""

import math

import numpy as np

from vsr.dsp.stft import stft_db


def envelope(data):
    bins = min(data.shape[1], 1200)
    starts = np.arange(bins) * data.shape[1] // bins
    return np.maximum.reduceat(np.abs(data).max(axis=0), starts)


def listening_spectra(tracks):
    levels = []
    for samples, sr in tracks:
        size = 2 ** round(math.log2(sr * 0.04))
        hop = size // 4
        padded = np.pad(samples, ((0, 0), (0, hop // 2)))
        db, _, _ = stft_db(padded, sr, n_fft=size, win_length=size, hop=hop, window="hann")
        # One-sided amplitude doubles only bins with a negative-frequency partner.
        matrix = db.numpy()
        matrix[:, [0, -1], :] -= 20 * math.log10(2)
        levels.append(matrix)
    peak = max(float(db.max()) for db in levels)
    ceiling = 0 if peak <= -200 else 10 * math.ceil(peak / 10)
    grids = {
        str(i): np.clip((db - ceiling + 80) * (255 / 80), 0, 255).astype(np.uint8)  # DESIGN §8.8
        for i, db in enumerate(levels)
    }
    return grids, ceiling

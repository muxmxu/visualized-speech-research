"""Early RIR arrivals from sampled signals or first-order shoebox images."""

from math import ceil, dist, log10

import numpy as np
from scipy.signal import find_peaks


def estimate_arrivals(h, sr, reference, threshold_db, separation_ms):
    """Group close peaks by magnitude, retaining polarity and file sample indices."""
    magnitude = np.abs(h)
    anchor = int(magnitude.argmax())
    if magnitude[anchor] == 0:
        return {"anchor": None, "peaks": [], "total": 0}
    # Both endpoints can contain a peak, particularly after delay compensation.
    indices, _ = find_peaks(
        np.r_[-1.0, magnitude, -1.0],
        height=reference * 10 ** (threshold_db / 20),
        distance=ceil(separation_ms * sr / 1000),
    )
    indices -= 1
    total = len(indices)
    if total > 256:
        indices = np.sort(indices[np.argsort(-magnitude[indices], kind="stable")[:256]])
    return {
        "anchor": anchor,
        "total": total,
        "peaks": [
            {
                "sample": int(i),
                "value": float(h[i]),
                "db": 20 * log10(float(magnitude[i]) / reference),
            }
            for i in indices
        ],
    }


def image_arrivals(room, source, mics, channel, reflection, speed, sr, latency_ms):
    """Point source, omnidirectional receivers and one pressure coefficient for all walls."""
    mic = mics[channel]
    direct = dist(source, mic)
    reference_distance = min(dist(source, m) for m in mics)

    def arrival(name, distance, gain):
        return {
            "path": name,
            "sample": sr * (distance / speed + latency_ms / 1000),
            "db": 20 * log10(gain * reference_distance / distance),
        }

    first = arrival("Direct", direct, 1)
    peaks = [first]
    for axis, walls in enumerate((("X−", "X+"), ("Y−", "Y+"), ("Floor", "Ceiling"))):
        for wall, coordinate in zip(walls, (0, room[axis]), strict=True):
            image = list(source)
            image[axis] = 2 * coordinate - source[axis]
            peaks.append(arrival(wall, dist(image, mic), reflection))
    return {
        "anchor": first["sample"],
        "total": len(peaks),
        "peaks": sorted(peaks, key=lambda p: p["sample"]),
        "sr": sr,
        "latency_ms": latency_ms,
        "reflection": reflection,
    }

"""Selection measurements. Array coordinates are seconds relative to the input."""

import math

import numpy as np
from scipy import ndimage, signal


def db(value):
    return 20 * math.log10(value) if value > 0 else None


def windows(x, width):
    starts = np.arange(0, len(x), width)
    counts = np.minimum(width, len(x) - starts)
    power = np.add.reduceat(np.square(x, dtype=np.float64), starts)
    return starts, np.sqrt(power / counts)


def levels(x, sr, window_ms, sine_reference):
    starts, rms = windows(x, max(1, round(sr * window_ms / 1000)))
    scale = math.sqrt(2) if sine_reference else 1
    rms *= scale
    # Silence has a separate bin at the histogram floor.
    bins = np.arange(-120, 7)
    hist = np.histogram(rms, np.r_[0, 10.0 ** (bins[1:] / 20), np.inf])[0]
    imin, imax, peak = np.argmin(x), np.argmax(x), np.argmax(abs(x))
    low, high = np.argmin(rms), np.argmax(rms)
    active = rms[rms > 0]
    bits = 0
    if x[peak]:
        # Exact signed PCM grid occupied by the decoded samples, not container metadata.
        if x[imax] >= 1 or x[imin] < -1 or np.any(x * 2**23 != np.rint(x * 2**23)):
            bits = 32
        else:
            used = int(np.bitwise_or.reduce(np.abs(x * 2**23).astype(np.int32)))
            bits = 25 - (used & -used).bit_length()
    metrics = {
        "Peak (dBFS)": db(abs(x[peak])),
        "Maximum": float(x[imax]),
        "Minimum": float(x[imin]),
        "DC (%)": 100 * float(x.mean(dtype=np.float64)),
        "Clipped samples": int(np.count_nonzero(abs(x) >= 1)),
        "PCM bits (est.)": bits,
        "Total RMS (dB)": db(scale * np.sqrt(np.mean(np.square(x, dtype=np.float64)))),
        "Min RMS (dB)": db(rms[low]),
        "Max RMS (dB)": db(rms[high]),
        "Mean RMS (dB)": db(rms.mean()),
        "Range (dB)": db(rms[high] / rms[low]) if rms[low] else None,
        "P95–P5 (dB)": db(np.percentile(active, 95) / np.percentile(active, 5))
        if active.size
        else None,
    }
    locations = {
        "Peak (dBFS)": int(peak),
        "Minimum": int(imin),
        "Maximum": int(imax),
        "Min RMS (dB)": int(starts[low]),
        "Max RMS (dB)": int(starts[high]),
    }
    if metrics["Clipped samples"]:
        locations["Clipped samples"] = int(np.argmax(abs(x) >= 1))
    return metrics, locations, {"x": bins, "Windows (%)": hist * 100 / len(rms)}


def phase(x, y, sr, window_ms):
    step = max(1, round(sr * window_ms / 1000))
    starts = np.arange(0, len(x), step)

    def sums(a, b):
        return np.add.reduceat(np.multiply(a, b, dtype=np.float64), starts)

    xy, xx, yy = sums(x, y), sums(x, x), sums(y, y)
    denominator = np.sqrt(xx * yy)
    curve = np.divide(xy, denominator, out=np.full(len(xy), np.nan), where=denominator > 0)
    total = np.sqrt(xx.sum() * yy.sum())
    return (
        {
            "Correlation": float(xy.sum() / total) if total else None,
            "Opposed windows": int(np.count_nonzero(curve < 0)),
        },
        {},
        {"x": starts / sr, "Correlation": curve},
    )


def k_weight(x, sr):
    # De Man's bilinear transform of the two BS.1770 sections at the source rate.
    k = math.tan(math.pi * 1681.974450955533 / sr)
    v = 10 ** (3.999843853973347 / 20)
    m = v**0.4996667741545416
    u = k / 0.7071752369554196
    y = signal.lfilter(
        [v + m * u + k * k, 2 * (k * k - v), v - m * u + k * k],
        [1 + u + k * k, 2 * (k * k - 1), 1 - u + k * k],
        x,
    )
    k = math.tan(math.pi * 38.13547087602444 / sr)
    u = k / 0.5003270373238773
    return signal.lfilter(
        [1, -2, 1], [1, 2 * (k * k - 1) / (1 + u + k * k), (1 - u + k * k) / (1 + u + k * k)], y
    )


def loudness(data, sr):
    # Block energies are summed across the chosen mono or stereo channels.
    power = np.zeros(data.shape[1], dtype=np.float64)
    true_peak = 0.0
    for x in data:
        power += k_weight(x, sr) ** 2
        true_peak = max(
            true_peak, float(np.max(abs(signal.resample_poly(x, 4, 1, window=("kaiser", 8.6)))))
        )
    cumulative = np.r_[0.0, np.cumsum(power)]
    boundaries = np.rint(np.arange(1 + len(power) * 10 // sr) * sr / 10).astype(int)

    def blocks(n):
        a, b = boundaries[:-n], boundaries[n:]
        return (cumulative[b] - cumulative[a]) / (b - a)

    def lu(p):
        return -0.691 + 10 * np.log10(p)

    def gated(p, relative):
        absolute = p[p > 10 ** ((-70 + 0.691) / 10)]
        return (
            absolute[absolute > absolute.mean() * 10 ** (relative / 10)]
            if absolute.size
            else absolute
        )

    momentary, short = blocks(4), blocks(30)
    integrated, distribution = gated(momentary, -10), gated(short, -20)
    metrics = {
        "Integrated (LUFS)": float(lu(integrated.mean())) if integrated.size else None,
        "LRA (LU)": float(np.diff(np.percentile(lu(distribution), [10, 95]))[0])
        if distribution.size
        else None,
        "True peak (dBTP, 4×)": db(true_peak),
    }
    curves = {"x": boundaries[4:] / sr}
    for name, p in [("Momentary", momentary), ("Short-term", short)]:
        metrics[name + " max (LUFS)"] = float(lu(p.max())) if np.any(p > 0) else None
        curve = np.full(len(momentary), np.nan)
        index = np.flatnonzero(p > 0)
        curve[index + len(momentary) - len(p)] = lu(p[index])
        curves[name] = curve
    return metrics, {}, curves


def diagnostics(x, sr, silence_db, silence_ms, click_factor):
    width = max(1, round(0.01 * sr))
    _, rms = windows(x, width)
    # A click has two large adjacent slopes of opposite sign.
    diff = np.diff(x, prepend=x[0], append=x[-1])
    noise = ndimage.uniform_filter1d(np.abs(diff), size=max(5, width), mode="nearest")
    clicks = (diff[:-1] * diff[1:] < 0) & (
        np.minimum(abs(diff[1:]), abs(diff[:-1])) > click_factor * np.maximum(noise[:-1], 1e-5)
    )
    metrics = {}
    runs = []
    for k, (name, flags, stride) in enumerate(
        [
            ("Clip", abs(x) >= 1, 1),
            ("Click", clicks, 1),
            ("Silence", rms < 10 ** (silence_db / 20), width),
        ]
    ):
        edges = np.flatnonzero(np.diff(flags, prepend=False, append=False)).reshape(-1, 2)
        spans = np.minimum(edges * stride, len(x))
        if name == "Silence":
            spans = spans[(spans[:, 1] - spans[:, 0]) * 1000 >= silence_ms * sr]
        metrics[name] = len(spans)
        runs.append(np.column_stack((spans / sr, np.full(len(spans), k))))
    events = np.concatenate(runs)
    return metrics, {}, {"events": events[events[:, 0].argsort()]}


def peak_note(freqs, values):
    k = int(values[1:].argmax()) + 1
    if values[k] <= -200:
        return None
    # Quadratic interpolation in dB reduces the bias between FFT bins.
    shift = 0
    if k + 1 < len(values):
        a, b, c = map(float, values[k - 1 : k + 2])
        if b > a and b > c and math.isfinite(a + c):
            shift = 0.5 * (a - c) / (a - 2 * b + c)
    hz = float(freqs[1]) * (k + shift)
    pitch = 69 + 12 * math.log2(hz / 440)
    midi = round(pitch)
    note = ("C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B")[midi % 12]
    return f"{hz:.1f} Hz · {note}{midi // 12 - 1} {round((pitch - midi) * 100):+d} ¢"

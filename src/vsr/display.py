"""Display arrays and annotations in the running VSR workbench. Times are in seconds."""

import json

import numpy as np

from vsr import _push, session
from vsr.frame import encode_frame


def audio(x, *, sr, name="Audio", layout=None):
    """Show [N], [C,N] or [N,C] audio, or a dictionary of named arrays."""
    _push(x, sr, name, "audio", layout=layout, focus=True)


def spectrogram(x, *, sr, hop, name="STFT", value_scale="magnitude", freq_axis=None):
    """Show a [frequency,time] matrix. Default frequency range is DC to Nyquist."""
    axis = {"type": "linear", "f_max": sr / 2} if freq_axis is None else freq_axis
    _push(x, sr, name, "feature", hop=hop, freq_axis=axis, value_scale=value_scale, focus=True)


def curve(times, values, *, name="Curve", unit="", labels=None, y_scale="linear"):
    """Plot one or more curves with shared times. Return the new lane ID."""
    arrays = {
        "times": np.asarray(times, dtype=np.float32),
        "values": np.asarray(values, dtype=np.float32),
    }
    header = {"kind": "curve", "name": name, "unit": unit, "labels": labels, "y_scale": y_scale}
    return json.loads(session._request("/annotations", encode_frame(arrays, header)))["id"]


def events(items, *, name="Events"):
    """Plot (start, end, label) intervals. Return the new lane ID."""
    header = {"kind": "events", "name": name, "items": list(items)}
    return json.loads(session._request("/annotations", encode_frame({}, header)))["id"]

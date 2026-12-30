"""Visualized Speech Research public API."""

from importlib import import_module

from vsr import session
from vsr.presets import resolve_preset, spec_line

__all__ = ["display", "display_rir", "resolve_preset", "rir", "session", "show", "spec_line"]


def __getattr__(name):
    if name in {"display", "dsp", "plot", "rir"}:
        module = import_module(f"vsr.{name}")
        globals()[name] = module
        return module
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


def _audio_layout(shape) -> str:
    if len(shape) == 1:
        return "[N]"
    if len(shape) == 2:
        if shape[0] <= 8:
            return "[C,N]"
        if shape[1] <= 8:
            return "[N,C]"
    raise ValueError("Cannot infer audio layout. Pass layout= or kind='feature'.")


def _show_array(x, kind):
    import numpy as np
    import torch

    if isinstance(x, torch.Tensor):
        if x.layout != torch.strided or x.is_quantized:
            raise ValueError("Tensor lanes require dense, unquantized data")
        x = x.detach().cpu()
        complex_values = x.is_complex()
    elif isinstance(x, np.ndarray) and x.dtype.kind in "bfiuc":
        complex_values = x.dtype.kind == "c"
    else:
        raise ValueError("Tensor lanes require a numeric NumPy array or torch tensor")
    if complex_values:
        if kind == "audio":
            raise ValueError("Complex tensors require feature interpretation")
        x = abs(x)
    if isinstance(x, torch.Tensor):
        if x.is_floating_point():
            x = x.float()
        x = x.numpy(force=True)

    if kind == "audio" and x.dtype.kind in "iu":
        info = np.iinfo(x.dtype)
        midpoint = 2 ** (info.bits - 1)
        if info.min == 0:
            # Center offset-binary PCM before casting to preserve neighbors of the midpoint.
            centered = np.bitwise_xor(x, midpoint)
            x = centered.view(f"i{centered.itemsize}")
        return x.astype(np.float32, order="C") / float(midpoint), complex_values
    return x.astype(np.float32, order="C", copy=False), complex_values


def show(
    x,
    *,
    sr: int,
    name: str = "tensor",
    kind: str = "audio",
    layout: str | None = None,
    hop: int | None = None,
    freq_axis: dict | None = None,
    value_scale: str | None = None,
) -> None:
    """Push a tensor or a dictionary of named tensors to a running vsr server."""
    _push(x, sr, name, kind, layout, hop, freq_axis, value_scale, focus=False)


def _push(x, sr, name, kind, layout=None, hop=None, freq_axis=None, value_scale=None, *, focus):
    from vsr.frame import encode_frame

    entries = x.items() if isinstance(x, dict) else ((name, x),)
    for lane_name, value in entries:
        data, complex_values = _show_array(value, kind)
        if kind == "audio":
            interpretation = {"layout": _audio_layout(data.shape) if layout is None else layout}
        else:
            interpretation = {
                "axes": "[F,T]",
                "hop": hop,
                "freq_axis": freq_axis,
                "value_scale": "magnitude" if complex_values else value_scale,
            }
        frame = encode_frame(
            data,
            {
                "name": lane_name,
                "kind": kind,
                "sr": sr,
                "interpretation": interpretation,
                "focus": focus,
            },
        )
        session._request("/push", frame)


def display_rir(x=None, *, sr=None, name="RIR", lanes=None, room=None, channel=0, view="arrivals"):
    """Show named [C,N] RIRs, existing lane IDs, or all open audio in Arrivals or STFT.

    Returns lane IDs in display order. Use room= with an ArrivalRoom or geometry dictionary.
    """
    import json

    from vsr.frame import encode_frame
    from vsr.rir import ArrivalRoom, _samples

    arrays = {}
    if x is not None:
        if lanes is not None or sr is None:
            raise ValueError("Provide sr and omit lanes when pushing RIRs")
        entries = x if isinstance(x, dict) else {name: x}
        if not entries:
            raise ValueError("Pass at least one RIR")
        arrays = {key: _samples(value) for key, value in entries.items()}
    geometry = None if room is None else ArrivalRoom.model_validate(room).model_dump(mode="json")
    frame = encode_frame(
        arrays, {"sr": sr, "lanes": lanes, "channel": channel, "geometry": geometry, "view": view}
    )
    return json.loads(session._request("/rir/display", frame))["lanes"]

"""RIR analysis shared by scripts and the workbench. No running server is required."""

import numpy as np
from pydantic import BaseModel, ConfigDict, Field, FiniteFloat, model_validator

from vsr import _show_array
from vsr.dsp.arrivals import estimate_arrivals, image_arrivals

Point = tuple[FiniteFloat, FiniteFloat, FiniteFloat]


class ArrivalRoom(BaseModel):
    model_config = ConfigDict(extra="forbid")

    room_m: Point
    source_m: Point
    mics_m: list[Point] = Field(min_length=1, max_length=256)
    reflection: FiniteFloat = Field(gt=0, le=1)
    sr: int = Field(gt=0, strict=True)
    speed_m_s: FiniteFloat = Field(default=343, ge=250, le=450)
    latency_ms: FiniteFloat = Field(default=0, ge=0, le=60000)

    @model_validator(mode="after")
    def check_locations(self):
        for point in [self.source_m, *self.mics_m]:
            if not all(0 < x < size for x, size in zip(point, self.room_m, strict=True)):
                raise ValueError("Source and microphones must lie inside the room")
        if self.source_m in self.mics_m:
            raise ValueError("Source and microphone positions must differ")
        return self

    def paths(self, channel: int = 0):
        """Return direct and first-order image paths, preserving fractional delays."""
        if not 0 <= channel < len(self.mics_m):
            raise ValueError("No geometry for the selected microphone")
        return image_arrivals(
            self.room_m,
            self.source_m,
            self.mics_m,
            channel,
            self.reflection,
            self.speed_m_s,
            self.sr,
            self.latency_ms,
        )


class ArrivalOptions(BaseModel):
    model_config = ConfigDict(extra="forbid")
    channel: int = Field(default=0, ge=0, strict=True)
    threshold_db: FiniteFloat = Field(default=-40, ge=-80, le=0)
    separation_ms: FiniteFloat = Field(default=1, ge=0.05, le=10)


def analyze_track(data, sr, options):
    if not data.size or not np.isfinite(data).all():
        raise ValueError("RIR must contain finite samples")
    if options.channel >= data.shape[0]:
        raise ValueError("Invalid channel")
    reference = max(abs(float(data.min())), abs(float(data.max())))
    result = estimate_arrivals(
        data[options.channel], sr, reference, options.threshold_db, options.separation_ms
    )
    return {"sr": sr, **result}


def _samples(x):
    data, _ = _show_array(x, "audio")
    if data.ndim == 1:
        return data[None, :]
    if data.ndim != 2:
        raise ValueError("RIRs require [N] or [C,N] arrays")
    return data


def arrivals(x, *, sr: int, channel=0, threshold_db=-40, separation_ms=1):
    """Estimate discrete peaks of one [N] or [C,N] RIR, not physical path labels."""
    if not isinstance(sr, int) or sr <= 0:
        raise ValueError("Expected a positive integer sample rate")
    options = ArrivalOptions(
        channel=channel, threshold_db=threshold_db, separation_ms=separation_ms
    )
    return analyze_track(_samples(x), sr, options)

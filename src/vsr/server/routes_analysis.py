"""Authenticated single-file measurements and EQ response."""

from typing import Annotated, Literal

import numpy as np
from fastapi import HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field, FiniteFloat, model_validator

from vsr.dsp import analysis, equalizer
from vsr.frame import encode_frame


class Band(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["peak", "notch", "low_shelf", "high_shelf", "lowpass", "highpass", "bandpass"]
    hz: FiniteFloat = Field(gt=0)
    q: FiniteFloat = Field(ge=0.1, le=100)
    gain_db: FiniteFloat = Field(ge=-24, le=24)


Bands = Annotated[list[Band], Field(min_length=1, max_length=8)]


class Interval(BaseModel):
    model_config = ConfigDict(extra="forbid")
    t0: FiniteFloat
    t1: FiniteFloat
    channel: int = Field(ge=0)

    @model_validator(mode="after")
    def increasing(self):
        if self.t1 <= self.t0:
            raise ValueError("An increasing interval is required")
        return self


class EqPreview(Interval):
    bands: Bands


def check_bands(bands, sr):
    if any(b.hz >= sr / 2 for b in bands):
        raise HTTPException(422, "EQ frequency must be below Nyquist")


class AnalysisRequest(Interval):
    kind: Literal["phase", "levels", "loudness", "diagnostics", "eq"]
    bands: Bands | None = None
    compare: int | None = Field(None, ge=0)
    window_ms: int = Field(50, ge=1, le=10000)
    sine_reference: bool = False
    silence_db: FiniteFloat = Field(-50, ge=-160, le=0)
    silence_ms: int = Field(150, ge=10, le=60000)
    click_factor: FiniteFloat = Field(8, ge=2, le=100)


def register_analysis(app, session, find_audio, heavy_compute):
    @app.post("/api/lanes/{lane_id}/analysis")
    def analyze(lane_id: str, body: AnalysisRequest):
        c, other = body.channel, body.compare
        with session.lock:
            lane = find_audio(lane_id)
            sr = lane.sr
            if c >= lane.data.shape[0] or (
                other is not None and (other >= lane.data.shape[0] or other == c)
            ):
                raise HTTPException(422, "Invalid channel or channel pair")
            start = max(0, round((body.t0 - lane.offset) * sr))
            end = min(lane.data.shape[1], round((body.t1 - lane.offset) * sr))
            if end <= start:
                raise HTTPException(422, "No audio in the selected interval")
            origin = lane.offset + start / sr
            data = lane.data[:, start:end].numpy()
        with heavy_compute:
            x = data[c]
            match body.kind:
                case "eq":
                    if body.bands is None:
                        raise HTTPException(422, "Select at least one EQ band")
                    check_bands(body.bands, sr)
                    metrics, locations, arrays = {}, {}, equalizer.response(body.bands, sr)
                case "levels":
                    metrics, locations, arrays = analysis.levels(
                        x, sr, body.window_ms, body.sine_reference
                    )
                case "phase":
                    if other is None:
                        raise HTTPException(422, "Phase needs two distinct channels")
                    metrics, locations, arrays = analysis.phase(x, data[other], sr, body.window_ms)
                case "loudness":
                    if sr < 8000:
                        raise HTTPException(422, "Loudness requires at least 8 kHz")
                    channels = [c] if other is None else [c, other]
                    metrics, locations, arrays = analysis.loudness(data[channels], sr)
                case "diagnostics":
                    metrics, locations, arrays = analysis.diagnostics(
                        x, sr, body.silence_db, body.silence_ms, body.click_factor
                    )
        return Response(
            encode_frame(
                {key: np.asarray(value, dtype=np.float32) for key, value in arrays.items()},
                {
                    "metrics": metrics,
                    "locations": {key: origin + i / sr for key, i in locations.items()},
                    "origin": origin,
                },
            ),
            media_type="application/octet-stream",
            headers={"Cache-Control": "no-store"},
        )

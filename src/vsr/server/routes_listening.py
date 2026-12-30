"""Local comparison player. Browsing and auditioning never publish editor lanes."""

import json
from pathlib import Path
from typing import Annotated

import numpy as np
import torch
from fastapi import HTTPException, Response
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field

from vsr.dsp.listening import envelope, listening_spectra
from vsr.frame import encode_frame
from vsr.io.listening import catalog, read_pack, resolve_tracks, verified_audio
from vsr.server.session import Lane


class Location(BaseModel):
    path: str = Field(min_length=1)


class SceneRequest(Location):
    scene: int = Field(ge=0)


class ImportRequest(SceneRequest):
    indices: list[Annotated[int, Field(ge=0)]] = Field(min_length=1, max_length=2)


def checked(fn, *args):
    try:
        return fn(*args)
    except (OSError, ValueError, RuntimeError) as exc:
        raise HTTPException(422, str(exc)) from exc


def finite(value):
    """Null for NaN and Infinity: manifests may hold them, browsers reject them in JSON."""
    return json.loads(json.dumps(value), parse_constant=lambda _: None)


def describe(root):
    comparison, manifest = read_pack(root)
    return finite(
        {
            "config": comparison.model_dump(),
            "scenes": [s.model_dump(exclude={"tracks"}) for s in manifest.scenes],
            "arms": manifest.arms,
            "base_hash": manifest.frozen_bss_sha256,
            "extra": manifest.model_extra,
        }
    )


def scene_data(root, body, mode):
    comparison, manifest = read_pack(root)
    if body.scene >= len(manifest.scenes):
        raise ValueError("Unknown listening scene")
    scene = manifest.scenes[body.scene]
    rows = list(resolve_tracks(root, comparison.conditions, scene).items())
    if mode == "edit":
        if max(body.indices) >= len(rows) or len(set(body.indices)) != len(body.indices):
            raise ValueError("Invalid listening conditions")
        rows = [rows[i] for i in body.indices]
    tracks = [verified_audio(path, scene.tracks[c.id]) for path, c in rows]
    if mode == "edit":
        return [
            Lane(c.label, str(path), torch.from_numpy(data), sr, listening_note=c.note)
            for (path, c), (data, sr) in zip(rows, tracks, strict=True)
        ]
    if mode == "spectra":
        grids, high = listening_spectra(tracks)
        return encode_frame(grids, {"high": high})
    arrays, info = {}, []
    for i, ((path, c), (data, sr)) in enumerate(zip(rows, tracks, strict=True)):
        # Exact: verified_audio accepts PCM16 only and reads it as int16 / 32768.
        arrays[f"audio{i}"] = (data * 32768).astype(np.int16)
        arrays[f"peaks{i}"] = envelope(data)
        record = scene.tracks[c.id]
        info.append(
            {
                "sr": sr,
                "file": path.relative_to(root).as_posix(),
                "sha256": record if isinstance(record, str) else record.sha256,
                "source": None if isinstance(record, str) else record.source,
                "extra": {} if isinstance(record, str) else record.model_extra,
            }
        )
    return encode_frame(arrays, finite({"tracks": info}))


def register_reading(app, heavy, locate):
    """The read-only routes. `locate` turns the requested path into a pack directory."""

    @app.post("/api/listening/pack")
    def pack(body: Location):
        return checked(describe, locate(body.path))

    @app.post("/api/listening/scene")
    def audio(body: SceneRequest):
        return Response(
            checked(scene_data, locate(body.path), body, "audio"),
            media_type="application/octet-stream",
            headers={"Cache-Control": "no-store"},
        )

    @app.post("/api/listening/spectra")
    def spectra(body: SceneRequest):
        root = locate(body.path)
        with heavy:
            payload = checked(scene_data, root, body, "spectra")
        return Response(
            payload, media_type="application/octet-stream", headers={"Cache-Control": "no-store"}
        )


def resolved(path: str) -> Path:
    return Path(path).expanduser().resolve()


def register_listening(app, session, heavy, connections):
    @app.post("/api/listening/catalog")
    def library(body: Location):
        return checked(catalog, resolved(body.path))

    register_reading(app, heavy, resolved)

    @app.post("/api/listening/edit")
    async def edit(body: ImportRequest):
        lanes = await run_in_threadpool(checked, scene_data, resolved(body.path), body, "edit")
        with session.lock:
            # Prefer the topmost open copy. Its edits and history belong to its lane ID.
            opened = {}
            for previous in session.lanes:
                previous.solo = False
                if previous.listening_note is not None:
                    opened.setdefault(previous.source, previous)
            lanes = [opened.get(lane.source, lane) for lane in lanes]
            focused = {lane.id for lane in lanes}
            lanes[0].mute = False
            lanes[0].solo = True
            session.lanes[:] = lanes + [lane for lane in session.lanes if lane.id not in focused]
            result = [lane.metadata() for lane in lanes]
        await connections.broadcast()
        return {"lanes": result}

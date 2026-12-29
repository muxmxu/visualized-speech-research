"""Read research-listening metadata without importing the page generator."""

import hashlib
import tomllib
from pathlib import Path

import soundfile as sf
from pydantic import AliasChoices, BaseModel, Field, JsonValue


class Condition(BaseModel):
    id: str = Field(min_length=1)
    label: str = Field(min_length=1)
    note: str
    description: str = ""
    facts: JsonValue = None


class Detail(BaseModel):
    title: str
    items: list[str] = []
    body: str = ""


class Comparison(BaseModel):
    conditions: list[Condition] = Field(min_length=2)
    title: str = ""
    question: str = ""
    context: str = ""
    caption: str = ""
    common: str = ""
    format: str = ""
    selection: str = ""
    comparisons: list[Detail] = []
    sections: list[Detail] = []
    provenance: str = ""


class Track(BaseModel):
    file: str | None = None
    path: str | None = None
    sha256: str | None = None
    frames: int | None = None
    channels: int | None = None
    sample_rate: int | None = None
    sample_width_bytes: int | None = None
    source: JsonValue = Field(
        None, validation_alias=AliasChoices("source_file", "source_path", "source")
    )


class Scene(BaseModel):
    dir: str
    sample_id: str = Field("", validation_alias=AliasChoices("sample_id", "sid"))
    r: float | str | None = None
    speakers: JsonValue = None
    info: str = ""
    tracks: dict[str, Track | str] = Field(validation_alias=AliasChoices("tracks", "files"))


class Manifest(BaseModel):
    scenes: list[Scene] = Field(min_length=1)
    arms: JsonValue = None
    frozen_bss_sha256: str | None = None


def read_pack(pack: Path) -> tuple[Comparison, Manifest]:
    config, manifest = pack / "comparison.toml", pack / "manifest.json"
    if config.is_symlink() or manifest.is_symlink():
        raise ValueError("Listening metadata must not be symlinks")
    with config.open("rb") as stream:
        comparison = Comparison.model_validate(tomllib.load(stream))
    contents = Manifest.model_validate_json(manifest.read_bytes())
    if len({Path(scene.dir) for scene in contents.scenes}) != len(contents.scenes):
        raise ValueError("Duplicate scene directory")
    return comparison, contents


def catalog(source: Path) -> list[dict]:
    """List only explicit pack, listening, task or workspace locations."""
    if source.is_file():
        if source.name not in {"comparison.toml", "manifest.json", "index.html", "compare.html"}:
            raise ValueError("Choose a listening pack or its comparison.toml")
        source = source.parent
    if not source.is_dir():
        raise ValueError("Listening directory not found")
    if (source / "comparison.toml").is_file():
        paths = [source / "comparison.toml"]
    else:
        patterns = [
            "*/comparison.toml",
            "listening/*/comparison.toml",
            "*/listening/*/comparison.toml",
            "agent_workspace/*/listening/*/comparison.toml",
        ]
        paths = sorted(
            {
                p
                for pattern in patterns
                for p in source.glob(pattern)
                if p.resolve() == p and (p.parent / "manifest.json").is_file()
            },
            key=lambda p: p.stat().st_mtime_ns,
            reverse=True,
        )
    if not paths:
        raise ValueError("No listening packs with comparison.toml and manifest.json")
    return [{"root": str(path.parent), "name": path.parent.name} for path in paths]


def verified_audio(path: Path, raw: Track | str):
    """Match the local delivery, without interpreting provenance as a file to open."""
    record = Track(sha256=raw) if isinstance(raw, str) else raw
    if record.sha256:
        with path.open("rb") as stream:
            actual = hashlib.file_digest(stream, "sha256").hexdigest()
        if actual != record.sha256.lower():
            raise ValueError(f"{path.name}: SHA-256 differs from manifest")
    with sf.SoundFile(path) as audio:
        if (
            audio.format not in {"WAV", "WAVEX"}
            or audio.subtype != "PCM_16"
            or audio.channels not in (1, 2)
            or not audio.frames
        ):
            raise ValueError(f"{path.name}: expected a nonempty mono or stereo PCM16 WAV")
        for field, actual_value in (
            ("channels", audio.channels),
            ("sample_rate", audio.samplerate),
            ("sample_width_bytes", 2),
            ("frames", audio.frames),
        ):
            expected = getattr(record, field)
            if expected is not None and expected != actual_value:
                raise ValueError(f"{path.name}: {field} differs from manifest")
        return audio.read(dtype="float32", always_2d=True).T.copy(), audio.samplerate


def scene_tracks(source: Path) -> dict[Path, Condition]:
    """Resolve a comparison.toml or one of its scene folders in presentation order."""
    if source.is_dir():
        for pack in source.parents:
            if (pack / "comparison.toml").is_file() and (pack / "manifest.json").is_file():
                break
        else:
            return {}
        directory = source.relative_to(pack)
    else:
        pack = source.parent
        directory = None

    comparison, manifest = read_pack(pack)
    scenes = manifest.scenes
    if directory is None:
        scene = scenes[0]
    else:
        suffixes = {directory.relative_to(parent) for parent in directory.parents}
        matches = [item for item in scenes if Path(item.dir) in suffixes]
        if not matches:
            return {}
        if len(matches) != 1:
            raise ValueError(f"Ambiguous listening scene: {directory}")
        scene = matches[0]
    return resolve_tracks(pack, comparison.conditions, scene)


def resolve_tracks(pack: Path, conditions: list[Condition], scene: Scene) -> dict[Path, Condition]:
    folder = Path(scene.dir)
    if (
        not folder.parts
        or folder.is_absolute()
        or ".." in folder.parts
        or (pack / folder).resolve() != pack / folder
    ):
        raise ValueError(f"Invalid listening scene directory: {scene.dir}")
    ids = {item.id for item in conditions}
    if len(ids) != len(conditions) or ids != scene.tracks.keys():
        raise ValueError(f"Listening conditions do not match scene: {scene.dir}")
    tracks = {}
    for item in conditions:
        record = scene.tracks[item.id]
        # A string is a digest for the conventional <id>.wav file.
        remote = None if isinstance(record, str) else record.file or record.path
        name = Path(remote or f"{item.id}.wav")
        if not name.is_absolute() and ".." in name.parts:
            raise ValueError(f"Invalid listening track name: {name}")
        # Separate reference and output trees can share a scene suffix. Absolute
        # paths are provenance only, so only their basename is used locally.
        if not name.is_absolute() and name.parent.parts[-len(folder.parts) :] == folder.parts:
            path = pack / name
        else:
            path = pack / folder / name.name
        if path.suffix.lower() != ".wav" or path.resolve() != path or path in tracks:
            raise ValueError(f"Invalid or duplicate listening track: {path}")
        tracks[path] = item
    return tracks


def listening_page(paths: list[Path]) -> Path | None:
    if len(paths) != 1 or paths[0].name not in {"index.html", "compare.html"}:
        return None
    page = paths[0]
    markers = (
        b"<!doctype html>\n<!-- research-listening:generated -->",
        b"<!doctype html>\n<!-- listening-page:generated -->",
    )
    with page.open("rb") as stream:
        if not stream.read(max(map(len, markers))).startswith(markers):
            raise ValueError(f"Expected a generated research-listening page: {page}")
    return page

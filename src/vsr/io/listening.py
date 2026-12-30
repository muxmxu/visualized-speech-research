"""Read research-listening metadata without importing the page generator."""

import hashlib
import os
import tomllib
from pathlib import Path

import soundfile as sf
from pydantic import AliasChoices, BaseModel, ConfigDict, Field, JsonValue, ValidationError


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
    model_config = ConfigDict(extra="allow")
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
    model_config = ConfigDict(extra="allow")
    dir: str
    sample_id: str = Field("", validation_alias=AliasChoices("sample_id", "sid"))
    r: float | str | None = None
    speakers: JsonValue = None
    info: str = ""
    tracks: dict[str, Track | str] = Field(validation_alias=AliasChoices("tracks", "files"))


class Manifest(BaseModel):
    model_config = ConfigDict(extra="allow")
    scenes: list[Scene] = Field(min_length=1)
    arms: JsonValue = None
    frozen_bss_sha256: str | None = None


def read_pack(pack: Path) -> tuple[Comparison, Manifest]:
    config, manifest = pack / "comparison.toml", pack / "manifest.json"
    if config.is_symlink() or manifest.is_symlink():
        raise ValueError("Listening metadata must not be symlinks")
    contents = Manifest.model_validate_json(manifest.read_bytes())
    if len({Path(scene.dir) for scene in contents.scenes}) != len(contents.scenes):
        raise ValueError("Duplicate scene directory")
    if config.is_file():
        with config.open("rb") as stream:
            comparison = Comparison.model_validate(tomllib.load(stream))
    else:
        comparison = Comparison(
            title=pack.name,
            conditions=[Condition(id=key, label=key, note="") for key in contents.scenes[0].tracks],
        )
        # Older standalone manifests use path for the producer's location and file
        # for a local relative path. Keep local subtrees when they are present.
        for scene in contents.scenes:
            for record in scene.tracks.values():
                if isinstance(record, Track) and record.path and not record.file:
                    name = Path(record.path)
                    if (
                        not name.is_absolute()
                        and ".." not in name.parts
                        and not (pack / name).exists()
                    ):
                        record.file = name.name
    return comparison, contents


def is_pack(root: Path) -> bool:
    manifest = root / "manifest.json"
    if not manifest.is_file() or manifest.is_symlink():
        return False
    if (root / "comparison.toml").is_file():
        return True
    # A manifest.json in an arbitrary folder may describe a different application.
    try:
        contents = Manifest.model_validate_json(manifest.read_bytes())
    except ValidationError:
        return False
    return len(contents.scenes[0].tracks) >= 2


def metadata_stat(root: Path) -> os.stat_result:
    """When a pack last changed: its comparison.toml, or manifest.json without one."""
    config = root / "comparison.toml"
    return (config if config.is_file() else root / "manifest.json").stat()


def pack_roots(source: Path) -> list[Path]:
    if is_pack(source):
        return [source]
    patterns = (
        "*/manifest.json",
        "listening/*/manifest.json",
        "*/listening/*/manifest.json",
        "agent_workspace/*/listening/*/manifest.json",
    )
    roots = {
        p.parent
        for pattern in patterns
        for p in source.glob(pattern)
        if p.resolve() == p and is_pack(p.parent)
    }
    return sorted(roots, key=lambda root: metadata_stat(root).st_mtime_ns, reverse=True)


def catalog(source: Path) -> list[dict]:
    """List packs or locate the exact source selected in the workbench."""
    if source.is_file() and source.suffix.lower() == ".wav":
        match = locate_scene(source.parent)
        if match:
            root, index, tracks = match
            if source in tracks:
                return [
                    {
                        "root": str(root),
                        "name": root.name,
                        "scene": index,
                        "condition": list(tracks).index(source),
                    }
                ]
        raise ValueError("WAV is not part of a listening scene")
    if source.is_file():
        if source.name not in {"comparison.toml", "manifest.json", "index.html", "compare.html"}:
            raise ValueError("Choose a listening pack or its manifest.json")
        roots = [source.parent]
    elif source.is_dir():
        roots = pack_roots(source)
        if not roots:
            match = locate_scene(source)
            if match:
                root, index, _ = match
                return [{"root": str(root), "name": root.name, "scene": index}]
    else:
        raise ValueError("Listening directory not found")
    if not roots:
        raise ValueError("No listening packs with a scene manifest.json")
    return [{"root": str(root), "name": root.name} for root in roots]


def verify_pack(root: Path) -> None:
    """Check every track of every scene, as opening each scene would."""
    comparison, manifest = read_pack(root)
    for scene in manifest.scenes:
        try:
            for path, item in resolve_tracks(root, comparison.conditions, scene).items():
                verified_audio(path, scene.tracks[item.id])
        except (OSError, ValueError, RuntimeError) as exc:
            raise ValueError(f"Scene {scene.dir}: {exc}") from exc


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


def locate_scene(source: Path) -> tuple[Path, int, dict[Path, Condition]] | None:
    for pack in source.parents:
        if is_pack(pack):
            break
    else:
        return None
    directory = source.relative_to(pack)
    comparison, manifest = read_pack(pack)
    suffixes = {directory.relative_to(parent) for parent in directory.parents}
    matches = [i for i, item in enumerate(manifest.scenes) if Path(item.dir) in suffixes]
    if not matches:
        return None
    if len(matches) != 1:
        raise ValueError(f"Ambiguous listening scene: {directory}")
    index = matches[0]
    return pack, index, resolve_tracks(pack, comparison.conditions, manifest.scenes[index])


def scene_tracks(source: Path) -> dict[Path, Condition]:
    """Resolve a comparison.toml or one of its scene folders in presentation order."""
    if source.is_dir():
        match = locate_scene(source)
        return match[2] if match else {}
    comparison, manifest = read_pack(source.parent)
    return resolve_tracks(source.parent, comparison.conditions, manifest.scenes[0])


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

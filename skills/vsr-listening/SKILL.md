---
name: vsr-listening
description: Prepare or open matched speech synthesis, voice conversion and separation comparisons in VSR. Use for RA listening packs, 试听页, 合成质量试听, synchronized A/B listening, stereo spectrograms and moving a selected excerpt into the editor.
---

# VSR listening

Start with the local project's listening contract (often `LISTENING-PAGE.md`) if present. Keep WAVs, manifests, personal judgments and provenance local. Work from verified inputs. Preserve the original recordings, delivery directories and existing offline pages.

## Open an existing comparison

Find the pack with sibling `comparison.toml` and `manifest.json`. Reuse its condition labels, notes, order and scene identities. No HTML generation, conversion or file copying is needed.

- From the VSR checkout on macOS run `./Listen.command "$pack"`. Pass the project root instead to browse its `agent_workspace/*/listening/*` packs. With no argument the page uses the last location in that browser origin.
- With VSR installed run `vsr listen "$pack"`. For a checkout without a built frontend, run `npm ci && npm run build` in `frontend` first, then `uv run vsr listen "$pack"` at the root.
- To open both a trusted existing offline page and the first scene as editor lanes, use `vsr "$pack/index.html"` or `vsr "$pack/compare.html"`. Use `vsr "$pack/comparison.toml"` or `vsr "$pack/$scene"` to open all conditions directly in the editor. Keep the local server process running. Do not share authenticated URLs.

If the user also needs a standalone page, use the project's offline renderer or the separate `research-listening` skill in a fresh delivery directory. Keep its relative media paths intact. An offline page works independently of VSR.

## Prepare a new pack

State one listening question and explain what varies, what remains fixed and which comparison addresses it. Select matched scenes and verify timing before making a time-aligned comparison. Prefer a reference first. Explain any offset, trimming, different lengths, channel assignment or normalization. Preserve both microphones for stereo. Use nonempty PCM16 WAVs, one or two channels, and preserve the original rate. Record any conversion in the delivery metadata.

A minimal layout uses `example/ref.wav` and `example/out.wav` under the pack and the following two text files. Replace the illustrative text with verified details in the listener's language.

`comparison.toml`

```toml
title = "Speech onset"
question = "Does the first consonant survive synthesis?"
[[conditions]]
id = "ref"
label = "Reference"
note = "Original recording"
[[conditions]]
id = "out"
label = "Synthesis"
note = "Matched utterance"
```

`manifest.json`

```json
{"scenes":[{"dir":"example","sample_id":"example","tracks":{
  "ref":{"file":"ref.wav"},"out":{"file":"out.wav"}
}}]}
```

- Use unique IDs and one local file per condition per scene. Match the condition IDs exactly. Use relative paths within the pack, with no symlinks. Optional scene fields include `r`, `speakers` and `info`.
- Include known `sample_rate`, `frames`, `channels`, `sample_width_bytes`, `sha256` and `source_file` per track. Reuse supplied digests. Source paths are for display only.
- Keep short differences in `note`, other per-condition details in `description` and `facts`. Use `common`, `context`, `selection`, `format`, `provenance`, `[[comparisons]]` (title, body) and `[[sections]]` (title, items) for shared information. Identify model and checkpoint, training data, supervision, inference and rendering, and source. State which facts are unavailable and why.

## Check the listening experience

Check the order and labels, playback, a dragged loop, A/B switching, scene navigation and source details. Space toggles playback, 1–9 select conditions, A/B select the pair, up/down change scenes, Esc clears the interval. In the spectrum, inspect L and R separately using the shared scale. Per-file normalization removes information about original relative levels.

Only send a track or pair to the editor when editing is requested. Use Save As outside the delivery directory. Report a local launch command and the question being compared. Keep human judgments separate from measured differences.

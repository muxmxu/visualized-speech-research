---
name: vsr-listening
description: Prepare or open matched speech synthesis, voice conversion and separation comparisons in VSR. Use for RA listening packs, 试听页, 合成质量试听, synchronized A/B listening, stereo spectrograms and moving a selected excerpt into the editor. Also covers opening a pack from another device.
---

# VSR listening

Start with the project's or the user's listening contract (`LISTENING.md`) if present. Keep WAVs, manifests, personal judgments and provenance local. Work from verified inputs. Preserve the original recordings, delivery directories and existing offline pages.

## Open an existing comparison

Find the pack with sibling `comparison.toml` and `manifest.json`. Reuse its condition labels, notes, order and scene identities. No HTML generation, conversion or file copying is needed.

- From the VSR checkout on macOS run `./Listen.command "$pack"`. Pass the project root instead to browse its `agent_workspace/*/listening/*` packs. With no argument the page uses the last location in that browser origin.
- With VSR installed run `vsr listen "$pack"`. For a checkout without a built frontend, run `npm ci && npm run build` in `frontend` first, then `uv run vsr listen "$pack"` at the root.
- To open both a trusted existing offline page and the first scene as editor lanes, use `vsr "$pack/index.html"` or `vsr "$pack/compare.html"`. Use `vsr "$pack/comparison.toml"` or `vsr "$pack/$scene"` to open all conditions directly in the editor. Keep the local server process running. Do not share authenticated URLs.

## Listen from another device

`vsr listen --host ADDRESS "$pack"` shares packs read-only and prints one link. Run it on the machine that holds the audio. The service stays in the background, computes on the CPU and sends audio and spectra to the browser, so no file is copied beforehand.

- ADDRESS is this machine's address on a private network, such as its Tailscale address. Public addresses and `0.0.0.0` are refused. The port is 8790 unless `--port` says otherwise. Do not put the service behind a public tunnel or proxy.
- Every track of the pack is verified before the link appears. Repair the pack if the command refuses it.
- Running the command again reuses the service. It adds the new pack and keeps the link token. Without SOURCE it prints the link to the list of all shared packs. A project root as SOURCE shares every pack found under it.
- A link from another machine as SOURCE adds that machine's packs to this list, which gives one entry point for several machines. The browser then loads each pack directly from the machine that holds it.
- After a reboot run the same command again; links stay valid. After updating VSR run `vsr listen --stop` first. To revoke all links, stop the service and delete `share.json` in its state directory (`~/.vsr/share` unless `VSR_HOME` is set).

The link is a password for listening: anyone on that network who has it can hear every shared pack, including those of the machines whose links were added to this list. It cannot browse other files, edit or save. Give it to the listener directly and keep it out of logs, commits and shared documents. The editor link that `vsr` opens can read and overwrite audio, so never share that one. To edit from another device, forward the port with `ssh -L`.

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

Only send a track or pair to the editor when editing is requested. Use Save As outside the delivery directory. Report the link or the local launch command, and the question being compared. Keep human judgments separate from measured differences.

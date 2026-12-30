# Visualized! Speech Research (vsr)

English · [简体中文](README.zh-CN.md)

**vsr** is a local workbench for speech and acoustics research. Compare synthesized speech against a reference, open the same excerpt in a spectral editor, or inspect room impulse responses (RIRs) from a Python experiment. A Python backend runs the analysis and serves the interactive views in your browser.

[Quick start](#quick-start) · [Spectral editing](#spectral-editing) · [Listening comparisons](#listening-comparisons) · [RIR analysis](#rir-analysis) · [Python](#python)

![A time–frequency selection around a narrow tone and the corresponding spectrum in the English workbench](docs/images/workbench-en.png)

*A synthetic signal with a 5.1 kHz tone. The selection spans 1.200–1.860 s and 4,650–5,550 Hz. The cursor marks the nearest FFT bin at 5,093.75 Hz.*

## Quick start

To run from source, install [uv](https://docs.astral.sh/uv/getting-started/installation/), Python 3.11 or later, and [Node.js](https://nodejs.org/) with npm. We recommend Node.js 22.x starting at 22.13. Use a browser with WebGL 2 support.

```sh
git clone https://github.com/muxmxu/visualized-speech-research.git
cd visualized-speech-research
```

**macOS** — Double-click `VSR.command` in Finder or run `./VSR.command` from the repository root. The launcher prepares the Python environment and builds the browser interface on first use. Use `Listen.command` to open the listening page directly.

**Terminal** — On macOS or Linux, run the following from the repository root.

```sh
uv sync --locked
npm --prefix frontend ci
npm --prefix frontend run build
uv run --locked vsr
```

Keep the server running while you work. Drag a WAV file into the browser or open one from **Files**. Press `0` to fit all tracks and `Space` to play or pause. Use **EN / 中文** in the toolbar to change the interface language.

To try vsr without any recordings, start with the [synthetic RIR example](#compare-two-synthetic-responses).

For subsequent sessions, choose the command that matches your input. Replace the example paths with your own.

| Input | Command | Result |
| --- | --- | --- |
| One recording | `uv run vsr sample.wav` | Waveform and spectrogram |
| Two recordings | `uv run vsr reference.wav estimate.wav` | Separate tracks on a shared timeline |
| Audio directory | `uv run vsr ./audio` | File browser at that directory, or the listening page if a pack is detected |
| Listening pack | `uv run vsr listen ./pack` | Scene and condition selector |
| Model output | `uv run vsr features.npy` | Tensor view with layout and axis settings |

If a browser cannot open automatically, run `uv run vsr serve --no-browser` and open the printed URL locally. **Keep the workbench URL private.** It contains a token that grants access to the local session and files.

## Spectral editing

To inspect a narrow interference tone like the one above, select **W+S** on the track to see the waveform and spectrogram together.

1. Press `E` and drag a rectangle around the tone in the spectrogram. Enter exact values in **Start**, **End**, **Low Hz** and **High Hz** if needed.
2. Press `Space` to audition the selection. In **Frequency Analysis**, **Auto** uses Welch averaging if the interval contains a full analysis window. For a shorter interval, it takes an FFT of the entire selection. With no interval selected, it follows the playhead.
3. Lower the selection gain in small steps, then listen to the surrounding passage. Use `Delete` to erase the selected band, `B` to brush over a curved trace, or **EQ** to preview a filter before applying it.
4. Use **Save As** to write a separate file. Edits stay in the session until you explicitly save them.

To examine a single frame without clearing the selection, pause playback, set **Method** to **Frame**, enter a time in seconds under **Playhead** and press `Enter`. Choose **Hold** to keep that curve while examining another frame. Use **Inspect** to check levels, loudness, stereo phase correlation and possible clipping.

| Task | Control |
| --- | --- |
| Select a time interval across all frequencies | `T`, then drag |
| Zoom the timeline | `Ctrl` or `⌘` + wheel, then `0` to fit |
| Align tracks | Drag with `V` or enter an **Offset** |
| Undo / redo | `Ctrl+Z` / `Ctrl+Shift+Z`. On macOS, use `⌘` in place of `Ctrl`. |
| Close a track or one of its views | `×` beside the track name closes the track. With multiple views, `−` closes just that view. |

## Listening comparisons

A listening pack groups matched recordings by **scene** and **condition**. For example, each scene can be an utterance, with the reference and two synthesis systems as its conditions. See the [pack layout and minimal manifest](skills/vsr-listening/SKILL.md#prepare-a-new-pack) for the file structure.

1. Run `uv run vsr listen ./pack` or open its `manifest.json` with `uv run vsr ./pack/manifest.json`. If the listening page opens in Chinese, select **EN** in the toolbar.
2. Select a scene, enable **Compare A/B** and assign two conditions. Drag on the waveform to loop an excerpt. Press `A` and `B` to switch sources at the same position. Check timing alignment before interpreting a difference in the onset.
3. Select **Workbench** to inspect the current pair. The editor keeps the source directory, playhead and loop interval. The condition you were hearing appears first.

For read-only listening on a second device, run `uv run vsr listen --host 100.64.0.10 ./pack` on the machine holding the audio. Replace the example IP with that machine's private IPv4 or Tailscale address. The printed link grants access to all packs registered with this service. Share it only with intended listeners. Run `uv run vsr listen --stop` to stop the service.

## RIR analysis

Open the reference and estimated RIRs as separate tracks. Select **I** for a sample-level impulse plot. Each stem represents a sample at zero-based index `τ`. Its time in milliseconds is `1000 × τ / sample_rate`. Levels are relative to the largest absolute sample across all channels of that track.

Open **Arrivals** from the impulse view or the **RIR** panel. Choose the time reference according to the question you are investigating.

| Question | View |
| --- | --- |
| Did the estimator preserve the initial delay? | **File time** measures from sample zero. |
| How far apart are the early peaks? | **Align peaks** uses each selected channel's strongest peak as time zero. Click a stem to compare nearby candidates. Use **I ↗** to inspect the original samples. |
| How does the tail decay across frequencies? | **STFT** shows the full response. Click a time and frequency to compare the same point across tracks. Each plot uses its own channel peak as the level reference. |

Peaks detected from a waveform are candidate arrivals. With room dimensions, source and microphone coordinates, **Import geometry** adds predicted direct and first-order paths for a rectangular room. A close timing match alone cannot identify the reflecting surface. The built-in calculation does not require `pyroomacoustics`.

## Python

A Notebook can send data to an open workbench on the same machine. Use a kernel with `vsr` installed and keep the browser tab open. To run code inside the workbench instead, start a local console session from the repository root.

```sh
uv run --extra console vsr console
```

Open **IPython** at the bottom and press `Shift+Enter` to run a cell. The console runs with your local account's permissions. Run only trusted code. If another workbench is already running, set `os.environ["VSR_HOME"]` in the Notebook to the directory printed by the new console process before connecting.

### Compare two synthetic responses

Run this example in either environment. It requires no audio files.

```python
import numpy as np
import vsr

sr = 16_000
reference = np.zeros(1600, dtype=np.float32)
estimate = np.zeros_like(reference)
reference[[64, 144, 240, 320]] = [1, 0.25, -0.12, 0.06]
estimate[[64, 146, 240, 320]] = [1, 0.125, -0.10, 0.04]

ids = vsr.display_rir({"Reference": reference, "Estimate": estimate}, sr=sr)
```

![The Arrivals panel compares peaks at samples 144 and 146 with a two-sample offset](docs/images/arrivals-en.png)

Select the reference peak at **τ = 144**. The estimated peak is two samples later, **0.125 ms** at 16 kHz. Its amplitude is half as large, a **6.02 dB** reduction. Run `vsr.display_rir(lanes=ids, view="stft")` to inspect the same tracks without adding duplicates.

Use `vsr.session.audio(0)` to read the first audio track as a `[channels, samples]` array and its sample rate. The [Python examples](docs/manual-checks.md#python-rir) cover audio, spectrograms, curves, events and room geometry.

## Installation notes and references

- **Dependency versions.** Commit the corresponding lockfile when changing Python or frontend dependencies. [uv.lock](uv.lock) pins Python packages for the macOS launcher and Docker build. [frontend/package-lock.json](frontend/package-lock.json) pins packages for `npm ci`. Local environments and generated web assets stay out of Git.
- **After updating the checkout.** Repeat the installation and build commands if dependencies or frontend sources changed. The browser assets are built into `src/vsr/web/`.
- **Docker.** Run `docker compose up --build` and open the URL in the service log. The [Compose configuration](compose.yaml) mounts `./data` read-only at `/data` and publishes port 8765 on localhost.
- **Further reading.** [Release notes](CHANGELOG.md) · [Analyzer plugins](docs/plugins.md) · [Measurement procedures](docs/manual-checks.md) · [Design and signal definitions](docs/DESIGN.md). The detailed guides are in Chinese.

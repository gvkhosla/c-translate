# c-translate · desktop preview

A Mac app built with **TypeScript, Effect, Electron, and native whisper.cpp**.

**Catch two meanings of the same word before the meeting moves on.** With everyone’s permission, the live board shows a short reading in the room’s product language. If a term could change the outcome, the board puts the two possibilities side by side and asks a distinguishing question. A spoken clarification revises the board; a facilitator can also record the room’s own wording locally without changing the transcript or sending that note to a provider.

[**Try the example in your browser**](https://gvkhosla.github.io/meeting-sketch/) · [Download for Apple Silicon](https://github.com/gvkhosla/meeting-sketch/releases/tag/v0.5.0-desktop-preview) · [MIT license](LICENSE)

![The c-translate board shows the latest interpretation alongside the room’s recorded answer and the original transcript.](artwork/studio.png)

## Try it

1. Open **c-translate** and click **Try demo** for a two-turn example. No model, account, or microphone needed. From a checkout, run `npm ci && npm run build:demo` and open `build/desktop/index.html` for the same offline preview.
2. For a real meeting, click **Configure model**. Download **Whisper large-v3-turbo Q5** once (~548 MiB, SHA-256 verified), or choose an existing whisper.cpp GGML `.bin`. Get the room’s permission and click **Start recording**. The app warms the model before opening the microphone.
3. With sketches enabled, say: “Canceling the plan should stop the next renewal.” Pause. **Pin question** keeps the question about when access ends visible. Say: “They still have access until the paid period ends.” The sketch can revise its interpretation, but only **Record answer** closes the pinned question. The answer stays in this session and isn’t sent to the provider or included in the exported transcript. **Present sketch** hides the transcript and editor; press Escape to return.
4. **Stop recording** releases the mic, drains accepted audio in order, and makes the transcript available for export. **Discard** cancels the workers and clears the notebook. No meeting archive or autosave.

This is a **macOS 14+ Apple Silicon developer build**, locally ad-hoc signed, **not Apple-notarized**. If your Mac requires notarized downloads, build from source instead. The packaged app includes the native speech engine: no Python, Node, Homebrew, localhost server, or separate Whisper installation is required to run it. Model weights are not bundled.

### Where the data goes

**Transcription works offline after model setup.** A mono microphone stream goes over Electron IPC to a resident Effect TypeScript worker over private stdio. The worker runs in a separate process using the app’s Electron runtime and calls whisper.cpp through a native Node-API addon. The model loads once per session; the app does not write audio to disk or use browser speech services. English recognition, one room mic, phrase-level updates. No system audio, remote headset tracks, speaker identification or diarization yet.

**Sketches are optional and off by default.** Install a current Codex or Claude Code CLI, sign into your eligible subscription, then restart the app. It detects Codex first, then Claude. During recording, **Enable sketches** asks for separate consent before sending each new phrase, up to two earlier phrases from the same opt-in, and the prior sketch to that provider. Audio never goes to the sketch provider. Switching off cannot recall text already sent. No app API key; provider usage limits apply. The actual Codex path has been tested. Claude still needs a successful subscription-backed pilot.

## Build with us

Inspired by Michael Lailey’s idea of visualizing technical discussions *during* the meeting. For a first pilot, bring a real workflow disagreement: **does someone correct the sketch before anyone realizes they need to ask “what do you mean?”** Report an anonymized or fictional example in [Issues](https://github.com/gvkhosla/meeting-sketch/issues/new), not a private transcript.

### Development (Mac)

Use Node 22.12+ (tested with 24), npm, CMake 3.24+, and the Apple command-line build tools. First install/build needs internet for dependencies and SHA-256-pinned source archives for the binding and engine.

```sh
git clone https://github.com/gvkhosla/meeting-sketch.git
cd meeting-sketch
npm ci
npm run native     # source-builds the macOS 14 arm64 addon with embedded Metal kernels
npm start          # bundles the TypeScript worker, main/preload and renderer; launches Electron
```

Optional: set `MEETING_MODEL=/path/to/ggml-model.bin` or `MEETING_SKETCH_PROVIDER=codex|claude|off` before launch. The app remembers a chosen model path, not meeting contents.

```sh
npm run check      # TypeScript
npm test           # deterministic stop/discard, backlog, cancellation and consent tests
npm run build && npm run smoke:native -- /path/to/ggml-model.bin  # JFK twice in one worker
npm run package    # creates release/c-translate-darwin-arm64/c-translate.app
```

**Why Effect:** local decoding and optional sketching have different lifetimes. `src/session.ts` uses Effect queues and interruptible fibers, with bounded backlogs. Stop drains local work without waiting for cloud inference; discard suppresses late replies. Disabling sketches drops queued cloud text and forgets the previous provider-side card context for subsequent requests. Tests inject slow and failing decoders/providers so these guarantees don’t depend on timing.

- `src/recordings.ts` — one scope per recording, from model warmup through the final accepted phrase. Discarding during warmup interrupts the caller and releases the worker; another recording can start without restarting the app.
- `src/main.ts` — Electron composition root: a scoped `Layer` provides recordings through a `ManagedRuntime`. Promises terminate at Electron's handler boundary.
- `src/renderer/` — `notebook.ts` holds reactive session state in a `SubscriptionRef`; `view.ts` projects it into the DOM. `capture.worklet.ts` runs synchronous PCM segmentation on the audio thread. The desktop app and web demo share one renderer, stylesheet, and offline Inter font.
- `src/bridge.ts`, `src/preload.ts` — shared sandboxed IPC contract. `src/domain.ts` defines the typed error channel and Effect Schema decoder for untrusted sketch output.
- `src/native-worker.ts`, `src/whisper.ts` — the Effect worker and its parent. One native context per worker, one bounded PCM16 frame per request, no network listener. The packaged app launches its own executable with `ELECTRON_RUN_AS_NODE=1`; `native-worker.cjs` and `whisper.node` live outside `app.asar` in `Contents/Resources`.
- `native/CMakeLists.txt` — builds the upstream `@fugood/whisper.node` 1.1.3 binding and its pinned whisper.cpp submodule from source. The upstream arm64 npm binary requires macOS 15; **do not substitute that prebuild**. `npm run native` sets the arm64 deployment target to 14.0 and verifies the resulting Mach-O with `vtool`. Running on newer macOS is not a substitute for a pilot on macOS 14 hardware.
- `src/sketch.ts` — subscription CLI adapters. Only committed phrases enter the sketch lane.
- `npm run qa:mac` (`scripts/qa-mac.ts`) — optional packaged-app smoke using `agent-browser`, macOS synthetic speech and a synthetic MediaStream. Opt into the real provider test explicitly with `QA_PROVIDER=codex`. No physical microphone is opened by this test.

Run the [two-person alignment pilot](docs/alignment-pilot.md) to measure whether people notice a mismatch earlier than with a transcript alone. For a synthetic provider check, `npx tsx scripts/check-alignment.ts --live codex` explicitly uses a signed-in subscription. A passing model evaluation is not evidence that a real team noticed a misunderstanding sooner.

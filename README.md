# Meeting Sketch

**A local meeting transcriber with an optional live whiteboard.** Speak into one laptop microphone, read timestamped text as phrases finish, and export a plain-text transcript. No account is needed for transcription. If the room wants it, turn on a sketch that translates a product proposal into a flow and revises it when someone clarifies.

[Try the two-turn scripted demo](https://gvkhosla.github.io/meeting-sketch/) — the public page uses neither a microphone nor a model. Run locally for real speech.

## Setup

Requires Python 3.9+, `whisper-cli` from [whisper.cpp](https://github.com/ggml-org/whisper.cpp), and a desktop browser with Web Audio (start with Chrome). On a Mac:

```sh
git clone https://github.com/gvkhosla/meeting-sketch.git
cd meeting-sketch
brew install whisper-cpp
python3 get_model.py  # one-time ~560 MiB download; verifies SHA-256
python3 board.py
```

Open **http://127.0.0.1:8765**, get everyone’s consent, and click **Start microphone**. Stop to flush the final phrase. **Export transcript** downloads a `.txt` file. Wait for any queued decoding to finish before exporting the final transcript or closing the tab. Reload starts a new session.

The default model is **Whisper large-v3-turbo, Q5 quantized**: a multilingual model with a smaller footprint than full-precision large-v3. It runs locally, including offline after setup. To trade accuracy for lower latency, supply a smaller whisper.cpp GGML model. Model weights are not bundled; see the [model repository](https://huggingface.co/ggerganov/whisper.cpp) for attribution and other sizes.

```sh
python3 board.py --model /path/to/ggml-small.en.bin
python3 board.py --language fr   # defaults to en; auto also supported
```

## The meeting use case

Two people agree that “canceling stops renewal.” Do they also agree about when access ends? **Meeting sketch** turns the new transcript into one short interpretation, a flow, and, where useful, a question. “They keep access until period end” updates that same card. The verbatim ASR output stays separate from the model’s interpretation.

**Cloud sketches are off by default, on the server as well as in the UI.** To allow them, sign into a supported CLI with an eligible subscription and launch:

```sh
python3 board.py --provider codex   # Codex CLI, signed in with ChatGPT
# or: python3 board.py --provider claude  # Claude Code subscription
```

Then select **Sketch new transcript segments** and confirm with everyone. New text and the prior card go to that provider, never the microphone audio. Existing transcript history is not sent as a batch. Switch sketches off to stop future requests; this cannot recall a request already sent. No app API key. Provider plan limits and data policies apply. The Claude adapter still needs validation with an active eligible plan.

## Boundaries

- One room microphone; no automatic capture of remote participants on headphones, speaker identification, or separate meeting tracks.
- Short segments are decoded on pauses or after about 12 seconds of continuous speech. This is phrase-level transcription, not word streaming. Quiet speech may be missed; long turns can split midword. Inference speed depends on hardware. If decoding falls behind, capture stops and the queue drains rather than growing indefinitely.
- Audio travels only to the loopback server and briefly occupies a temporary WAV for `whisper-cli`. Temporary segment and output files are removed after decoding. The app keeps no archive, analytics, or browser storage. Export is deliberate. Do not expose the server on a network.
- `docs/capture.js` segments and encodes mono PCM; `local_asr.py` runs local inference; `docs/app.js` keeps transcript and sketch state separate; `board.py` serves both endpoints. No framework or Python dependencies.

## Build with us

Inspired by Michael Lailey’s idea of visualizing technical discussions **in the meeting**. First pilot: can someone correct the diagram *before* the team moves on? Also check missed words, capture-to-text delay and model performance on a real laptop. Open an [issue](https://github.com/gvkhosla/meeting-sketch/issues/new) with a fictional or anonymized exchange, not a private transcript.

Run `python3 -m unittest -v` for the HTTP/privacy regression tests. [MIT license](LICENSE).

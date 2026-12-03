# Meeting Sketch

A live whiteboard for the moment two people say “cancel” and mean different things. One person opens the board in a meeting. As the room talks, it turns a proposal into a small flow. A spoken correction revises **the same card**, not a transcript or a list of minutes.

**[Try the 20-second scripted preview](https://gvkhosla.github.io/meeting-sketch/)** → click **Try sample discussion**, then **Hear the correction**. The preview never listens or calls a model. You can also open `docs/index.html` directly from a checkout.

## Run a real meeting

Requirements: Python 3.9+, desktop Chrome with microphone permission, and a current **Codex CLI** signed in with ChatGPT (`codex login`), or **Claude Code** signed in with an eligible Claude subscription. No app API key, Python packages, or build step. Provider plan limits apply.

```sh
git clone https://github.com/gvkhosla/meeting-sketch.git
cd meeting-sketch
python3 board.py                 # ChatGPT via Codex
# or: python3 board.py --provider claude
```

1. Open **http://127.0.0.1:8765** in Chrome. Share this window or put it on a room display.
2. Ask everyone for consent; click **Start listening**. Say: “Canceling a plan should stop the next renewal.” Pause and let the card appear.
3. Clarify: “They keep workspace access until the end of the paid period.” Watch the same flow change. Use **Copy card** to take the result into your spec.

No mic? Expand **Type a proposal or correction**. This uses the real model too. Want only the original copy/paste prompt? [Use the chat skill](skills/sketch-this/SKILL.md).

## What the prototype can hear

**One laptop microphone, English, in-room first.** On a call it may hear speakers, but it does not capture system audio, remote headphones, or individual Zoom/Meet tracks. Browser speech recognition availability varies by browser, network and OS. Use typed input if unavailable. The board updates after finalized phrases and model inference, not word by word. Check the card before treating it as a decision.

## Data and controls

Browser speech recognition may send audio to the browser vendor. The local bridge sends batched phrases and the previous card to the selected CLI/model. Only use meeting material approved for both services. The app creates no meeting archive, has no analytics, and does not record audio itself. Provider data policies still apply. The bridge binds only to loopback; **do not expose it on a network**. Share your screen rather than forwarding the local port.

**Stop listening** stops capture; already queued phrases can finish. **Clear board** also forgets the visible card and pending text, and discards late results; it cannot retract requests already sent. Ctrl-C stops the server. If a CLI fails, check sign-in and plan limits in its terminal, then use **Retry last update**.

## Build from here

Inspired by Michael Lailey’s idea of visualizing technical product conversations *during* the meeting. The question for our first pilot: **does someone correct a consequential misunderstanding before the team moves on, without being prompted to ask for a diagram?**

- **First meeting:** use one real workflow discussion with consent. Note time to first useful sketch, unsolicited corrections, disruptive redraws, and anything the model incorrectly presents as settled. No need to save the transcript.
- **Next change:** use that evidence. If remote voices are missing, add explicit tab/system audio. If sketches are noisy or late, tune batching before adding more UI. If the language is off, try a short team glossary.
- **Small code map:** `docs/app.js` handles capture, batching, and card revisions. `board.py` serves the UI and calls the CLI. `docs/` doubles as a static, scripted preview. No framework or database.
- **Contribute:** [open an issue](https://github.com/gvkhosla/meeting-sketch/issues/new) with a fictional or anonymized exchange and the sketch you expected. Run `python3 -m unittest -v` before changes land.

Tested with a real Codex subscription and typed corrections. Claude adapter provided; a successful subscription-backed Claude run and a two-person microphone pilot still need confirmation.

[MIT license](LICENSE).

#!/usr/bin/env bash
# Optional packaged-app smoke test: synthetic speech only, no hardware microphone.
# Requires agent-browser, a local model and `npm run package`. Run from repo root.
set -euo pipefail
ROOT=$(pwd); APP="$ROOT/release/Meeting Sketch-darwin-$(node -p 'process.arch')/Meeting Sketch.app"
: "${MEETING_MODEL:=$ROOT/models/ggml-large-v3-turbo-q5_0.bin}"
[[ -f "$MEETING_MODEL" ]] || { echo 'Set MEETING_MODEL to a local GGML .bin'; exit 1; }
export MEETING_MODEL MEETING_SKETCH_PROVIDER="${QA_PROVIDER:-off}"
TMP=$(mktemp -d); PORT=$(node -e "const s=require('net').createServer().listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")
SESSION="qa-meeting-$$"; ab(){ agent-browser --session "$SESSION" "$@"; }
say -o "$TMP/test.aiff" 'Canceling the plan stops the next renewal. Keep workspace access until the paid period ends.'
afconvert -f WAVE -d LEI16@16000 "$TMP/test.aiff" "$TMP/test.wav"
codesign --verify --deep --strict "$APP"
"$APP/Contents/MacOS/Meeting Sketch" --remote-debugging-port="$PORT" --use-fake-device-for-media-stream --user-data-dir="$TMP/profile" >"$TMP/log" 2>&1 & PID=$!
cleanup(){ kill -TERM "$PID" 2>/dev/null || true; ab close >/dev/null 2>&1 || true; rm -rf "$TMP"; }; trap cleanup EXIT
for _ in {1..50}; do grep -q 'DevTools listening' "$TMP/log" && break; kill -0 "$PID" 2>/dev/null || { tail -10 "$TMP/log";exit 1; }; sleep .2; done
ab connect "$PORT"; ab wait --text 'Try demo' --timeout 20000; ab click '#secondary'; [[ -z "${QA_SCREENSHOT:-}" ]] || ab screenshot "$QA_SCREENSHOT"; ab click '#present'; ab eval 'if(!document.querySelector("#transcriptPane").hidden)throw Error("Transcript visible in presentation mode")'; ab click '#primary'; ab wait --text 'Access continues through the paid period'; ab click '#present'; ab click '#secondary'
# Exercise the Electron microphone permission handler with a Chromium fake device.
ab eval '(async()=>{const stream=await navigator.mediaDevices.getUserMedia({audio:true});const label=stream.getAudioTracks()[0].label;stream.getTracks().forEach(t=>t.stop());if(!/fake/i.test(label))throw Error("Expected a simulated input");return label;})()'
# Synthetic MediaStream goes through the actual capture worklet, IPC and native decoder.
node --input-type=module - "$TMP/test.wav" <<'JS' | ab eval --stdin
import {readFileSync} from 'node:fs';
const base64=readFileSync(process.argv[2]).toString('base64');
console.log(`navigator.mediaDevices.getUserMedia=async()=>{const c=new AudioContext({sampleRate:16000}),d=c.createMediaStreamDestination();window.speakTest=async()=>{const s=c.createBufferSource();s.buffer=await c.decodeAudioData(Uint8Array.from(atob('${base64}'),x=>x.charCodeAt(0)).buffer);s.connect(d);s.start();};await c.resume();return d.stream;};true`);
JS
ab click '#primary'; ab click '#agree'; ab wait --text 'Listening on this device' --timeout 20000
if [[ "$MEETING_SKETCH_PROVIDER" != off ]]; then ab click '#toggle'; ab click '#agree'; sleep 1; fi
ab eval 'window.speakTest()'; ab wait '#lines .phrase' --timeout 30000
if [[ "$MEETING_SKETCH_PROVIDER" != off ]]; then ab wait '#card:not([hidden])' --timeout 60000; ab eval 'document.querySelector("#card").innerText';fi
ab eval 'window.speakTest()'; sleep 2; ab click '#primary'; ab wait --text 'Session ended' --timeout 30000
ab eval 'if(document.querySelectorAll(".phrase").length<2 || document.querySelector("#primaryLabel").textContent!=="Export transcript" || document.querySelector("#export").disabled)throw Error("Final phrase missing or export unavailable");document.querySelector("#lines").innerText'

'use strict';
const $ = id => document.getElementById(id);
const local = location.hostname === '127.0.0.1';
const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
const say = text => { $('status').textContent = text; };
let prior = null, version = 0, pending = '', timer, busy = false, epoch = 0, mic = null, failed = false, sampleStep = 0;
function draw(card) {
  prior = card;
  $('read').textContent = card.read;
  $('flow').replaceChildren(...card.steps.map(step => {
    const li = document.createElement('li'), label = document.createElement('span');
    label.textContent = step; li.append(label); return li;
  }));
  $('revision').textContent = `${sampleStep ? 'Scripted sample' : 'Working sketch'} / ${++version}`;
  $('check').textContent = card.check ? `Check: ${card.check}` : '';
  $('copy').hidden = $('clear').hidden = false;
}
function schedule() {
  if (!timer && !busy && !failed && pending) timer = setTimeout(update, 2200);
}
function enqueue(line) {
  pending = (pending + '\n' + line.trim()).trim().slice(-4000);
  $('clear').hidden = false; schedule();
}
async function update() {
  timer = null;
  if (busy || !pending) return;
  const notes = pending, generation = epoch;
  pending = ''; busy = true; say('Sketching…');
  try {
    const r = await fetch('/sketch', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({notes,prior})});
    const data = await r.json();
    if (generation !== epoch) return;
    if (!r.ok) throw Error(data.error || 'Could not reach the local CLI.');
    if (data.card) draw(data.card);
    say(data.card ? 'Sketch updated.' : 'No change to the sketch.');
  } catch(e) {
    if (generation !== epoch) return;
    pending = (notes + '\n' + pending).slice(-4000); failed = true; stop();
    $('retry').hidden = false; say(`Update paused. ${e.message}`);
  } finally { busy = false; schedule(); }
}
$('retry').onclick = () => { failed = false; $('retry').hidden = true; schedule(); };
function stop() {
  const rec = mic; mic = null;
  if (rec) { rec.onend = rec.onresult = rec.onerror = null; rec.abort(); }
  $('listen').textContent = 'Start listening';
}
function clearBoard() {
  epoch++; stop(); clearTimeout(timer); timer = null; pending = ''; prior = null; version = sampleStep = 0; failed = false;
  $('retry').hidden = $('copy').hidden = $('clear').hidden = true;
  $('flow').replaceChildren(); $('read').textContent = 'What does the room mean?'; $('check').textContent = 'One proposal, drawn as a flow you can correct together.';
  $('revision').textContent = 'Blank board'; $('sample').textContent = 'Try sample discussion'; $('note').value = ''; say('Microphone off.');
}
$('clear').onclick = clearBoard;
$('listen').onclick = () => {
  if (mic) { stop(); say('Microphone off. Finishing any queued phrases.'); return; }
  if (!confirm('Does everyone agree to microphone capture and sending speech to the browser’s speech service and transcript to your selected AI provider?')) return;
  if (sampleStep) clearBoard();
  const rec = new Speech(); mic = rec; rec.continuous = true; rec.interimResults = false; rec.lang = 'en-US';
  rec.onresult = ev => { for (let i=ev.resultIndex; i<ev.results.length; i++) if (ev.results[i].isFinal) enqueue(ev.results[i][0].transcript); };
  rec.onerror = ev => { if (ev.error === 'no-speech') return; stop(); say(`Microphone off: ${ev.error}. Check browser permissions or type a proposal.`); };
  rec.onend = () => { if (mic === rec) { try {rec.start();} catch { stop(); say('Capture ended. Start again or use typed input.'); } } };
  try {rec.start(); $('clear').hidden = false; $('listen').textContent = 'Stop listening'; say('Listening for a product proposal…');} catch { stop(); say('Could not start microphone. Try typing instead.'); }
};
document.querySelector('form').onsubmit = ev => {
  ev.preventDefault(); const text = $('note').value.trim(); if (!text) return;
  if (sampleStep) clearBoard(); enqueue(text); $('note').value = ''; say('Added to discussion.');
};
$('copy').onclick = async () => { try {await navigator.clipboard.writeText([prior.read, prior.steps.join(' → '), prior.check].filter(Boolean).join('\n')); say('Card copied.');} catch { say('Clipboard unavailable. Select the card text to copy it.'); } };
$('sample').onclick = () => {
  if (!sampleStep && (prior || mic || pending || busy) && !confirm('Clear this board and show the scripted sample?')) return;
  if (sampleStep !== 1) {clearBoard(); sampleStep = 1;
    draw({read:'Canceling stops the next charge.', steps:['Cancel plan','Renewal off','Access ends when?'], check:'Does workspace access end now or at period end?'});
    say('Sample speaker: “Canceling should stop the renewal.”'); $('sample').textContent = 'Hear the correction';
  } else {sampleStep = 2;
    draw({read:'Cancel now. Keep access until the paid period ends.', steps:['Cancel plan','Keep access','Period ends','Access ends'],check:''});
    say('Sample speaker: “No, keep access until the end of the paid period.”'); $('sample').textContent = 'Replay sample';
  }
};
if (!local) { $('listen').hidden = $('entry').hidden = true; $('privacy').textContent = 'Scripted preview · no microphone or model calls. Run the local app from the source repo for a real discussion.'; say('Try the two-turn sample.'); }
else if (!Speech) { $('listen').disabled = true; $('entry').open = true; say('Speech recognition unavailable. Type below or open in desktop Chrome.'); }

'use strict';
const $ = id => document.getElementById(id);
const tell = s => $('status').textContent = s;
const local = location.hostname === '127.0.0.1';
let recorder, sessionStart, provider, queue = [], decoding = false, blocked = false;
let prior = null, sketchQueue = '', sketchBusy = false, generation = 0;
const transcript = [];
function stamp(seconds) {return `${Math.floor(seconds/60)}:${String(Math.floor(seconds%60)).padStart(2,'0')}`;}
function append(seconds,text) {
  const t = stamp(seconds), p = document.createElement('p'), time = document.createElement('b');
  time.textContent = t+'  '; p.append(time,document.createTextNode(text)); $('lines').append(p);
  if ($('lines').lastElementChild && $('lines').scrollHeight - $('lines').scrollTop - $('lines').clientHeight < p.offsetHeight + 80) $('lines').scrollTop = $('lines').scrollHeight;
  transcript.push(`[${t}] ${text}`); $('empty').hidden = true; $('export').disabled = false;
}
function draw(card) {
  prior = card; $('card').hidden = false; $('read').textContent = card.read;
  $('flow').replaceChildren(...card.steps.map(step => {const li=document.createElement('li'), span=document.createElement('span');span.textContent=step;li.append(span);return li;}));
  $('check').textContent = card.check ? 'Check: '+card.check : '';
}
async function post(path, body, type) {
  const r = await fetch(path,{method:'POST',headers:{'Content-Type':type},body});
  const data = await r.json(); if (!r.ok) throw Error(data.error || `Request failed (${r.status}).`); return data;
}
async function sketches() {
  if (sketchBusy || !sketchQueue || !$('enable').checked) return;
  sketchBusy = true; const notes=sketchQueue, rev=generation; sketchQueue=''; $('working').textContent='Sketching…';
  try {const {card}=await post('/sketch',JSON.stringify({notes,prior}),'application/json'); if (generation===rev) {if(card) draw(card); $('working').textContent='';}}
  catch(e) {if(generation===rev){$('enable').checked=false;sketchQueue='';generation++;$('working').textContent=`Sketches paused: ${e.message} Local transcription continues.`;}}
  finally {sketchBusy=false; sketches();}
}
$('enable').onchange = () => {
  generation++; sketchQueue='';
  if ($('enable').checked && !confirm(`Send new transcript segments and the prior sketch to ${provider}? Enable only with everyone’s consent.`)) $('enable').checked=false;
  $('working').textContent=$('enable').checked?'Sketches enabled for new audio.':'Sketches off. Previously sent requests cannot be recalled.';
};
async function decode() {
  if (decoding || blocked) return; decoding=true;
  try {while (queue.length) {
    const segment=queue[0], {text}=await post('/transcribe',segment.pcm,'application/octet-stream'); queue.shift();
    if (text) {append(segment.start,text); if(segment.rev===generation && $('enable').checked){sketchQueue=(sketchQueue+'\n'+text).trim().slice(-4000); sketches();}}
  }} catch(e) {blocked=true; stop(); $('retry').hidden=false; tell(`Local transcription paused: ${e.message} Retry to keep the queued audio.`);}
  finally {decoding=false; refresh();}
}
function refresh() {
  $('listen').disabled = blocked || Boolean(recorder?.stopping) || (!recorder && (queue.length>0 || decoding));
  $('export').disabled = !transcript.length;
  if (!blocked) tell(recorder?'Listening · microphone on.':queue.length?'Microphone off · finishing local transcription…':'Microphone off.');
}
$('retry').onclick=()=>{blocked=false;$('retry').hidden=true;decode();};
function stop() {if (recorder && !recorder.stopping) {recorder.stopping=true; recorder.node.port.postMessage('flush'); recorder.stream.getTracks().forEach(t=>t.stop()); $('listen').disabled=true;}}
$('listen').onclick=async()=>{
  if(recorder){stop();return;}
  if(!confirm('Does everyone agree to local microphone transcription?'))return;
  $('listen').disabled=true; let stream, ctx;
  try {
    stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1},video:false});
    ctx=new AudioContext({sampleRate:16000}); await ctx.audioWorklet.addModule('capture.js'); await ctx.resume();
    const source=ctx.createMediaStreamSource(stream), node=new AudioWorkletNode(ctx,'local-capture');
    const muted=ctx.createGain(); muted.gain.value=0; source.connect(node).connect(muted).connect(ctx.destination);
    const begin=performance.now(); sessionStart??=begin; const offset=(begin-sessionStart)/1000;
    recorder={node,stream,stopping:false}; $('listen').textContent='Stop microphone'; refresh();
    node.port.onmessage=({data})=>{
      if(data.done){ctx.close(); recorder=null; $('listen').textContent='Start microphone'; refresh(); return;}
      queue.push({start:offset+data.start,pcm:data.pcm,rev:generation}); decode();
      if(queue.length>=5 && !recorder?.stopping){stop(); $('privacy').textContent='Capture stopped to let the model catch up. Restart once queued segments finish, or use a smaller model.';}
    };
    stream.getAudioTracks()[0].onended=stop;
  } catch(e){stream?.getTracks().forEach(t=>t.stop()); if(ctx)ctx.close(); recorder=null; $('listen').disabled=false;tell(`Could not open microphone: ${e.message}`);}
};
$('export').onclick=()=>{const url=URL.createObjectURL(new Blob([transcript.join('\n')+'\n'],{type:'text/plain'}));const a=document.createElement('a');a.href=url;a.download='meeting-transcript.txt';a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);};
async function init(){
  if(local){try{const r=await fetch('/config');if(!r.ok)throw Error();const c=await r.json(); provider=c.provider;$('model').textContent=`On device · ${c.model}`;$('listen').disabled=false;$('toggle').hidden=!provider;$('mode').textContent=provider?`Optional: send text (never audio) to ${provider} for live flow sketches.`:'Cloud sketches off. To allow sketches, launch with --provider codex or --provider claude.';}catch{tell('Could not connect to the local server. Run board.py and reload.');}return;}
  $('listen').hidden=true;$('sample').hidden=false;$('privacy').textContent='Scripted preview. No microphone, model calls or data collection.';$('model').textContent='Sample transcript';tell('Try the two-turn example.');
  $('sample').onclick=()=>{if(!prior){append(0,'Canceling should stop the renewal.');draw({read:'Cancellation stops renewal.',steps:['Cancel plan','Renewal off','Access ends when?'],check:'Does access end now or at period end?'});$('sample').textContent='Hear the correction';}else{append(6,'Keep access until the end of the paid period.');draw({read:'Access continues through the paid period.',steps:['Cancel plan','Keep access','Period ends','Access ends'],check:''});$('sample').disabled=true;$('sample').textContent='Sample complete';}tell('Scripted sample.');};
}
init();

import { Chunk, Effect } from 'effect';
import { canExport, stamp, type Notebook } from './notebook.js';
import type { Card } from '../domain.js';
type Button =
  | 'primary'
  | 'secondary'
  | 'toggle'
  | 'settings'
  | 'export'
  | 'present'
  | 'agree'
  | 'cancel';
type NodeFor<K> = K extends Button
  ? HTMLButtonElement
  : K extends 'dialog'
    ? HTMLDialogElement
    : HTMLElement;
export const $ = <K extends string>(id: K) => {
  const el = document.getElementById(id);
  if (!el) throw Error('Missing UI element: ' + id);
  return el as NodeFor<K>;
};
function present(presenting: boolean) {
  document.body.classList.toggle('presenting', presenting);
  $('transcriptPane').hidden = presenting;
  $('present').textContent = presenting
    ? 'Return to transcript'
    : 'Present sketch';
  $('present').setAttribute('aria-pressed', String(presenting));
}
type ViewCard = Card & {
  readonly fork?: {
    readonly term: string;
    readonly alternatives: readonly [string, string];
  };
  readonly source?: string;
};
function draw(card: ViewCard | null) {
  const fork = card?.fork;
  const workspace = $('workspace');
  const firstPane = card ? $('sketchPane') : $('transcriptPane');
  if (workspace.firstElementChild !== firstPane) workspace.prepend(firstPane);
  workspace.classList.toggle('has-card', !!card);
  $('card').hidden = !card;
  $('sketchEmpty').hidden = Boolean(card);
  $('readingLabel').textContent = fork
    ? 'One phrase, two readings'
    : 'Current reading';
  $('reading').textContent = fork ? `“${fork.term}”` : card?.read || '';
  $('alternatives').hidden = !fork;
  $('alternativeA').textContent = fork?.alternatives[0] || '';
  $('alternativeB').textContent = fork?.alternatives[1] || '';
  $('steps').hidden = !!fork;
  $('steps').replaceChildren(
    ...(fork ? [] : card?.steps || []).map((step) => {
      const li = document.createElement('li');
      li.textContent = step;
      return li;
    }),
  );
  const question =
    card?.check || (fork ? 'Which reading fits what you mean?' : '');
  $('check').textContent = question;
  $('question').hidden = !question;
  $('present').hidden = !card;
}

function renderLines(lines: Notebook['lines'], previous?: Notebook['lines']) {
  const log = $('lines');
  const follow = log.scrollHeight - log.clientHeight - log.scrollTop < 50;
  const appended =
    previous?.length &&
    lines.length >= previous.length &&
    Chunk.unsafeHead(lines) === Chunk.unsafeHead(previous);
  if (!appended) log.replaceChildren();
  for (const { start, text } of Chunk.drop(
    lines,
    appended ? previous.length : 0,
  )) {
    const row = document.createElement('p'),
      time = document.createElement('time'),
      words = document.createElement('span');
    row.className = 'phrase';
    time.dateTime = `PT${Math.max(start, 0)}S`;
    time.textContent = stamp(start);
    words.textContent = text;
    row.append(time, words);
    log.append(row);
  }
  $('empty').hidden = !!lines.length;
  log.hidden = !lines.length;
  if (follow) log.scrollTop = log.scrollHeight;
}

// A static frontispiece, not an audio meter. Draw it once without sampling the mic.
function drawPhraseContours() {
  const ridge = (x: number, center: number, width: number) =>
    Math.exp(-(((x - center) / width) ** 2));
  const paths = Array.from({ length: 32 }, (_, row) => {
    const depth = row / 31;
    const points = Array.from({ length: 69 }, (_, sample) => {
      const x = sample / 68;
      const peaks =
        ridge(x, 0.335, 0.085) * (0.54 + 0.35 * Math.sin(depth * 5 + 0.05)) +
        ridge(x, 0.55 - 0.036 * Math.sin(depth * 4), 0.087) *
          (0.95 + 0.24 * Math.sin(depth * 4.8 + 0.5)) +
        ridge(x, 0.719, 0.079) * (0.5 + 0.15 * Math.cos(depth * 7));
      const px = 31 + 529 * x + depth * 43;
      const py = 160 + 64 * depth - 44 * x - peaks * 101;
      return `${sample ? 'L' : 'M'}${px.toFixed(1)} ${py.toFixed(1)}`;
    });
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', points.join(''));
    return path;
  });
  $('contours').replaceChildren(...paths);
}

// Keep the previous projection only to append new log rows without losing scroll or selection.
export function notebookView() {
  drawPhraseContours();
  let previous: Notebook | undefined;
  return (n: Notebook) => {
    if (previous?.lines !== n.lines) renderLines(n.lines, previous?.lines);
    if (previous?.card !== n.card) draw(n.card);
    if (previous?.presenting !== n.presenting) present(n.presenting);
    if (previous?.card !== n.card || previous?.presenting !== n.presenting) {
      const card: ViewCard | null = n.card;
      const source = n.presenting ? '' : card?.source?.trim();
      $('grounding').hidden = !source;
      $('sourcePhrase').textContent = source || '';
    }
    if (previous?.notice !== n.notice) {
      $('notice').textContent = n.notice;
      $('notice').hidden = !n.notice;
    }
    renderControls(n);
    previous = n;
  };
}
function renderControls(n: Notebook) {
  const {
    lifecycle: { phase },
    config,
    desktop: studio,
    modelBusy,
    sketchMessage,
  } = n;
  const sketchEnabled = n.consentFrom !== null,
    count = n.lines.length,
    turn = phase === 'demo' ? count : 0;
  const demo = phase === 'demo',
    recording = phase === 'recording',
    idle = phase === 'idle';
  const labels = {
    loading: ['Local setup', 'Checking local configuration…', 'Please wait'],
    idle: [
      config.ready ? 'Record a meeting' : 'Set up local transcription',
      config.ready
        ? 'Get a timestamped transcript on this Mac. No account needed.'
        : config.problem || 'Choose a local speech model before recording.',
      config.ready ? 'Start recording' : 'Choose model',
    ],
    warming: [
      'Preparing model',
      'Warming up local transcription. The microphone is off.',
      'Preparing…',
    ],
    permission: [
      'Microphone permission',
      'Allow microphone access on this device to begin.',
      'Opening microphone…',
    ],
    recording: [
      'Recording',
      'Listening on this device. Phrases appear after a pause.',
      'Stop recording',
    ],
    finishing: [
      'Finishing transcript',
      'Microphone off. Processing the remaining phrases locally.',
      'Finishing…',
    ],
    finished: [
      'Session ended',
      'Microphone off. Export your transcript before starting again.',
      count ? 'Export transcript' : 'New session',
    ],
    discarding: [
      'Discarding session',
      'Microphone off. Clearing this notebook…',
      'Discarding…',
    ],
    demo: [
      'Renewal & access',
      turn === 0
        ? 'Read a two-turn example. No microphone or model is used.'
        : `Turn ${turn} of 2 · ${turn === 1 ? 'Compare the possible readings.' : 'Read the sketch after the clarification.'}`,
      ['Try example', 'Show correction', 'Replay example'][turn],
    ],
  };
  const [state, detail, action] = modelBusy
    ? ['Model setup', 'Waiting for model setup to finish…', 'Model setup…']
    : labels[phase];
  $('state').textContent = state;
  $('sessionLabel').textContent = demo
    ? 'Scripted demo / Product discussion'
    : idle || phase === 'loading'
      ? 'Session setup / Microphone off'
      : 'Session notebook / Capture';
  const status = n.exported ? 'Transcript exported as plain text.' : detail;
  if ($('status').textContent !== status) $('status').textContent = status;
  $('primaryLabel').textContent = action;
  const startScreen = ['idle', 'loading', 'warming', 'permission'].includes(
    phase,
  );
  document.body.dataset.phase = phase;
  document.body.classList.toggle('start', startScreen);
  document.body.classList.toggle('compact-transport', !startScreen);
  $('guide').hidden = !startScreen;
  $('workspace').hidden = startScreen;
  const hasSketch = !!n.card || sketchEnabled || recording;
  $('workspace').classList.toggle('with-sketch', hasSketch);
  $('sketchPane').hidden = !hasSketch;
  $('tools').hidden = startScreen || (phase === 'finished' && !sketchMessage);
  $('primary').disabled =
    modelBusy || !(idle || recording || demo || phase === 'finished');
  const secondary = idle
    ? 'Try demo'
    : demo && studio
      ? 'Exit demo'
      : ['warming', 'permission'].includes(phase)
        ? 'Cancel'
        : ['recording', 'finishing'].includes(phase)
          ? 'Discard'
          : phase === 'finished' && count
            ? 'New session'
            : '';
  $('secondary').hidden = !secondary;
  $('secondary').textContent = secondary;
  $('secondary').disabled = modelBusy;
  $('settings').hidden = !studio;
  $('settings').disabled = modelBusy || !(idle || phase === 'finished');
  $('modelLabel').textContent = modelBusy ? 'Model setup…' : 'Local model';
  $('settings').title = config.model
    ? `Current model: ${config.model}`
    : 'Configure a local speech model';
  $('environment').textContent = demo
    ? 'Offline example'
    : 'On-device transcription';
  $('count').textContent = `${count} ${count === 1 ? 'phrase' : 'phrases'}`;
  $('export').disabled = !canExport(n);
  $('emptyTitle').textContent =
    phase === 'finished'
      ? 'No phrases captured.'
      : recording
        ? 'Listening for a phrase.'
        : 'Waiting for speech';
  $('emptyCopy').textContent = demo
    ? 'Read the first turn to see how a spoken idea becomes a working sketch.'
    : phase === 'finished'
      ? 'This session ended without a transcript.'
      : 'When someone finishes a phrase, their words will appear here with a timestamp.';
  const provider = config.provider === 'claude' ? 'Claude' : 'Codex';
  $('export').hidden = !demo;
  $('sketchEmptyTitle').textContent = sketchEnabled
    ? 'Waiting for a proposal.'
    : 'Sketches are off.';
  $('sketchIntro').textContent = sketchEnabled
    ? 'A working interpretation will appear here, separate from the original words.'
    : config.provider
      ? 'Keep transcribing locally, or enable sketches with the room’s permission.'
      : 'This notebook is transcript-only. No sketch provider is configured.';
  $('sketchNote').textContent = demo
    ? 'Scripted interpretation. Nothing is sent to a provider.'
    : sketchMessage ||
      (!config.provider
        ? 'No sketch provider configured. Transcription works without one.'
        : sketchEnabled
          ? `New transcript text goes to ${provider}. Audio stays on this device.`
          : `Optional · ${provider}. New text is shared only if everyone agrees.`);
  $('clarificationHint').hidden =
    !n.card || !(demo || (recording && sketchEnabled));
  $('clarificationHint').textContent = demo
    ? turn === 1
      ? 'Show the correction to see how a spoken clarification revises this sketch.'
      : 'The second phrase revised the sketch. Both original phrases stay in the transcript.'
    : 'Clarify aloud. After a pause, your next phrase can revise this sketch; the original words stay in the transcript.';
  $('toggle').hidden = !recording || !config.provider;
  $('toggle').disabled = n.sketchRequest !== null;
  $('toggle').textContent = sketchEnabled
    ? 'Turn sketches off'
    : 'Enable sketches';
}
let answerDialog: ((answer: boolean) => void) | undefined;
export function closeDialog(accepted = false) {
  if (!$('dialog').open) return;
  $('dialog').close();
  answerDialog?.(accepted);
  answerDialog = undefined;
}
export function ask(
  label: string,
  title: string,
  body: string,
  accept: string,
  destructive = false,
) {
  return Effect.async<boolean>((resume) => {
    const dialog = $('dialog');
    if (dialog.open) {
      resume(Effect.succeed(false));
      return;
    }
    $('dialogLabel').textContent = label;
    $('dialogTitle').textContent = title;
    $('dialogBody').textContent = body;
    $('agree').textContent = accept;
    $('agree').classList.toggle('danger', destructive);
    const respond = (accepted: boolean) => resume(Effect.succeed(accepted));
    answerDialog = respond;
    dialog.showModal();
    return Effect.sync(() => {
      if (answerDialog === respond) {
        answerDialog = undefined;
        dialog.close();
      }
    });
  });
}
$('agree').onclick = () => closeDialog(true);
$('cancel').onclick = () => closeDialog();
$('dialog').oncancel = (event) => {
  event.preventDefault();
  closeDialog();
};

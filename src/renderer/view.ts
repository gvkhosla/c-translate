import { Effect } from 'effect';
import type { StudioConfig } from '../bridge.js';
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
export type Phase =
  | 'idle'
  | 'demo'
  | 'warming'
  | 'permission'
  | 'recording'
  | 'finishing'
  | 'discarding'
  | 'finished'
  | 'loading';

export function notice(message = '') {
  $('notice').textContent = message;
  $('notice').hidden = !message;
}
let presenting = false;
function present(on: boolean) {
  presenting = on && !$('card').hidden;
  document.body.classList.toggle('presenting', presenting);
  $('transcriptPane').hidden = presenting;
  $('present').textContent = presenting
    ? 'Return to transcript'
    : 'Present sketch';
  $('present').setAttribute('aria-pressed', String(presenting));
}
$('present').onclick = () => present(!presenting);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && presenting && !$('dialog').open) present(false);
});
export function draw(card: Card | null) {
  $('card').hidden = !card;
  $('sketchEmpty').hidden = Boolean(card);
  $('reading').textContent = card?.read || '';
  $('steps').replaceChildren(
    ...(card?.steps || []).map((step) => {
      const li = document.createElement('li');
      li.textContent = step;
      return li;
    }),
  );
  $('check').textContent = card?.check || '';
  $('question').hidden = !card?.check;
  $('present').hidden = !card;
  if (!card) present(false);
}

interface ViewState {
  phase: Phase;
  config: StudioConfig;
  studio: boolean;
  turn: number;
  count: number;
  modelBusy: boolean;
  exporting: boolean;
  sketchEnabled: boolean;
  sketchBusy: boolean;
  sketchMessage: string;
}
export function renderView({
  phase,
  config,
  studio,
  turn,
  count,
  modelBusy,
  exporting,
  sketchEnabled,
  sketchBusy,
  sketchMessage,
}: ViewState) {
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
      'Scripted demo',
      turn === 0
        ? 'Read a two-turn example. No microphone or model is used.'
        : `Turn ${turn} of 2 · ${turn === 1 ? 'Read the correction to revise the sketch.' : 'The correction is reflected in the sketch.'}`,
      ['Try example', 'Show correction', 'Replay example'][turn],
    ],
  };
  const [state, detail, action] = modelBusy
    ? ['Model setup', 'Waiting for model setup to finish…', 'Model setup…']
    : labels[phase];
  $('state').textContent = state;
  $('state').classList.toggle('active', recording);
  if ($('status').textContent !== detail) $('status').textContent = detail;
  $('primaryLabel').textContent = action;
  const startScreen = ['idle', 'loading', 'warming', 'permission'].includes(
    phase,
  );
  document.body.dataset.phase = phase;
  document.body.classList.toggle('start', startScreen);
  $('workspace').hidden = startScreen;
  const hasSketch = !$('card').hidden || sketchEnabled;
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
    ? 'Scripted workspace'
    : 'On-device transcription';
  $('count').textContent = `${count} ${count === 1 ? 'phrase' : 'phrases'}`;
  $('export').disabled = exporting || !count || !(phase === 'finished' || demo);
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
  $('sketchIntro').textContent = sketchEnabled
    ? 'A sketch will appear when there’s a proposal to interpret.'
    : 'A second reading of the conversation, separate from the transcript.';
  $('sketchNote').textContent = demo
    ? 'Scripted interpretation. Nothing is sent to a provider.'
    : sketchMessage ||
      (!config.provider
        ? 'No sketch provider configured. Transcription works without one.'
        : sketchEnabled
          ? `New transcript text goes to ${provider}. Audio stays on this device.`
          : `Optional · ${provider}. New text is shared only if everyone agrees.`);
  $('toggle').hidden = !recording || !config.provider;
  $('toggle').disabled = sketchBusy;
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

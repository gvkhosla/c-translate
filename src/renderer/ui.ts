import { Cause, Effect, Stream } from 'effect';
import { io, type Card } from '../domain.js';
import { openMicrophone } from './microphone.js';
import { makeNotebook, type Notebook } from './notebook.js';
import { $, ask, closeDialog, notebookView } from './view.js';

const studio = window.studio;
const native = () => {
  if (!studio) throw Error('Desktop bridge unavailable.');
  return studio;
};
const call = <A>(fn: () => Promise<A>) => io('desktop', fn);
const saveDemo = (text: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const url = yield* Effect.acquireRelease(
        Effect.sync(() =>
          URL.createObjectURL(new Blob([text], { type: 'text/plain' })),
        ),
        (url) => Effect.sync(() => URL.revokeObjectURL(url)),
      );
      const a = document.createElement('a');
      a.href = url;
      a.download = 'meeting-sketch-demo.txt';
      a.click();
      yield* Effect.sleep('100 millis');
      return true;
    }),
  );

Effect.runFork(
  Effect.scoped(
    Effect.gen(function* () {
      const notebook = yield* makeNotebook({
        desktop: !!studio,
        config: call(() => native().config()),
        chooseModel: call(() => native().chooseModel()),
        start: call(() => native().start()),
        stop: call(() => native().stop()),
        discard: call(() => native().discard()),
        push: (s, share) => call(() => native().push(s.pcm, s.start, share)),
        setSketch: (on) => call(() => native().setSketch(on)),
        save: studio ? (text) => call(() => studio.exportText(text)) : saveDemo,
        ask,
        closeDialog: Effect.sync(() => closeDialog()),
        listen: (cb) =>
          Effect.acquireRelease(
            Effect.sync(() => native().onEvent((e) => run(cb(e)))),
            (off) => Effect.sync(off),
          ),
        microphone: (segment, disconnect) =>
          openMicrophone(
            (s) => run(segment(s)),
            (reason) => run(disconnect(reason)),
          ),
      });
      function run<A, E>(command: Effect.Effect<A, E>) {
        Effect.runFork(
          command.pipe(
            Effect.catchAllCause((cause) => {
              if (Cause.isInterruptedOnly(cause)) return Effect.void;
              const e = Cause.squash(cause);
              return notebook.report(
                e instanceof Error ? e.message : String(e),
              );
            }),
          ),
        );
      }
      const project = notebookView();
      const wording = $('roomWording') as HTMLInputElement;
      let shown: Card | null = null;
      let draftFor: Card | null = null;
      wording.oninput = () => {
        if (!draftFor || !wording.value)
          draftFor = wording.value ? shown : null;
      };
      $('roomClarifier').onsubmit = (e) => {
        e.preventDefault();
        const card = draftFor ?? shown;
        if (!card || !wording.value.trim()) return;
        run(
          Effect.gen(function* () {
            if (yield* notebook.recordWording(card, wording.value)) {
              wording.value = '';
              draftFor = null;
            } else {
              draftFor = shown;
              yield* notebook.report(
                'The reading changed. Review it before recording this wording.',
              );
            }
          }),
        );
      };
      $('clearRoomNote').onclick = () => run(notebook.clearWording);
      const render = (n: Notebook) => {
        project(n);
        shown = n.card;
        if (!shown) {
          wording.value = '';
          draftFor = null;
        }
        $('roomClarifier').hidden = !shown || n.presenting;
        $('roomNote').hidden = !n.roomNote;
        $('clearRoomNote').hidden = n.presenting;
        $('roomNoteText').textContent = n.roomNote
          ? `${n.roomNote.wording} (About: ${n.roomNote.subject})`
          : '';
      };
      $('primary').onclick = () => run(notebook.primary);
      $('secondary').onclick = () => run(notebook.secondary);
      $('settings').onclick = () => run(notebook.chooseModel);
      $('export').onclick = () => run(notebook.exportTranscript);
      $('toggle').onclick = () => run(notebook.toggleSketch);
      $('present').onclick = () => run(notebook.togglePresent);
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !$('dialog').open)
          run(notebook.leavePresentation);
      });
      window.addEventListener('pagehide', () => run(notebook.shutdown));
      yield* Effect.forkScoped(notebook.initialize);
      yield* Stream.runForEach(notebook.changes, (n) =>
        Effect.sync(() => render(n)),
      );
    }),
  ),
);

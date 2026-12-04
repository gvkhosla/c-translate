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
      a.download = 'c-translate-demo.txt';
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
      let shown: Notebook | undefined;
      let target: Card | null = null;
      let draftFor: Card | null = null;
      wording.oninput = () => {
        wording.setCustomValidity('');
        if (!draftFor || !wording.value)
          draftFor = wording.value ? target : null;
      };
      $('pinQuestion').onclick = () => {
        if (shown?.card) run(notebook.pinQuestion(shown.card));
      };
      $('roomClarifier').onsubmit = (e) => {
        e.preventDefault();
        const card = draftFor ?? target;
        if (!card) return;
        if (!wording.value.trim()) {
          wording.setCustomValidity('Enter the room’s wording.');
          wording.reportValidity();
          return;
        }
        run(
          Effect.gen(function* () {
            if (yield* notebook.recordWording(card, wording.value)) {
              wording.value = '';
              draftFor = null;
            } else {
              draftFor = target;
              yield* notebook.report(
                'The reading changed. Check the question before submitting again.',
              );
            }
          }),
        );
      };
      $('removeFollowUp').onclick = () => {
        if (shown?.followUp) run(notebook.removeFollowUp(shown.followUp));
      };
      const render = (n: Notebook) => {
        const active = document.activeElement;
        project(n);
        const { followUp, presenting } = n;
        const editable = !presenting &&
          ['demo', 'recording', 'finishing', 'finished'].includes(n.lifecycle.phase);
        const pin = $('pinQuestion');
        const remove = $('removeFollowUp');
        const title = $('followUpTitle');
        const previous = shown;
        const previouslyAsked = Boolean(target?.check);
        target = followUp?.card ?? n.card;
        const needsAnswer = Boolean(target?.check);
        const replayed = n.lifecycle.phase === 'demo' &&
          (previous?.lines.length ?? 0) > n.lines.length;
        if (!target || (!followUp && previous?.followUp) || replayed) {
          wording.value = '';
          wording.setCustomValidity('');
          draftFor = null;
        }
        pin.hidden = !editable || !n.card?.check || !!followUp;
        $('question').hidden = !n.card?.check || followUp?.card === n.card;
        $('followUp').hidden = !followUp;
        remove.hidden = !editable;
        if (previous?.followUp !== followUp) {
          title.textContent = followUp?.answer
            ? followUp.card.check ? 'Room’s answer' : 'Room’s wording'
            : 'Pinned question';
          remove.textContent = followUp?.answer ? 'Remove note' : 'Unpin question';
          $('followUpSubject').textContent = followUp?.card.check || followUp?.card.read || '';
          $('followUpAnswer').textContent = followUp?.answer || '';
          $('followUpAnswer').hidden = !followUp?.answer;
        }
        const form = $('roomClarifier');
        form.hidden = !target || !editable || !!followUp?.answer;
        const subjectId = followUp ? 'followUpSubject' : needsAnswer ? 'check' : 'reading';
        wording.setAttribute('aria-describedby', subjectId + ' wordingPrivacy');
        if (previouslyAsked !== needsAnswer) {
          $('wordingLabel').textContent = needsAnswer
            ? 'Answer in the room’s own words'
            : 'Add the room’s own wording';
          $('saveWording').textContent = needsAnswer ? 'Record answer' : 'Record wording';
        }
        shown = n;
        if (editable && followUp && previous?.followUp !== followUp) {
          (followUp.answer ? title : wording).focus();
        } else if (active?.closest('.follow-up, #pinQuestion') && active.closest('[hidden]')) {
          const next = !pin.hidden ? pin
            : !form.hidden ? wording
            : !$('present').hidden ? $('present')
            : $('primary');
          next.focus();
        }
      };
      $('primary').onclick = () => run(notebook.primary);
      $('secondary').onclick = () => run(notebook.secondary);
      $('settings').onclick = () => run(notebook.chooseModel);
      $('export').onclick = () => run(notebook.exportTranscript);
      $('toggle').onclick = () => run(notebook.toggleSketch);
      $('present').onclick = () => run(notebook.togglePresent);
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && shown?.presenting && !$('dialog').open)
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

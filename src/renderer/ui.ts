import { Cause, Effect, Exit, Fiber, Scope } from 'effect';
import type { StudioConfig } from '../bridge.js';
import {
  $,
  ask,
  closeDialog,
  draw,
  notice,
  renderView,
  type Phase,
} from './view.js';
import type { SessionEvent } from '../session.js';
import { openMicrophone, type Segment } from './microphone.js';
import { io } from '../domain.js';
(function meetingSketchRenderer() {
  'use strict';
  const studio = window.studio;
  const native = () => {
    if (!studio) throw Error('Desktop bridge unavailable.');
    return studio;
  };
  type Capture = {
    scope: Scope.CloseableScope;
    serial: Effect.Semaphore;
    pending: Set<Fiber.RuntimeFiber<void>>;
    mic?: Effect.Effect.Success<ReturnType<typeof openMicrophone>>;
    invalid?: boolean;
    consentFrom?: number;
  };
  const transcript: string[] = [];
  let config: StudioConfig = {
    ready: false,
    model: '',
    provider: null,
    problem: '',
  };
  let phase: Phase = studio ? 'loading' : 'demo';
  let session: Capture | null = null,
    turn = 0,
    modelBusy = false,
    exporting = false;
  let sketchEnabled = false,
    sketchBusy = false,
    sketchMessage = '';

  const sample = [
    {
      start: 0,
      text: 'Canceling a plan should stop the next renewal. We shouldn’t charge them again.',
      card: {
        read: 'Cancellation stops the next charge.',
        steps: ['Cancel plan', 'Turn off renewal'],
        check: 'Does access end immediately, or at the end of the paid period?',
      },
    },
    {
      start: 7,
      text: 'Right, but keep their access until the end of the period they’ve already paid for.',
      card: {
        read: 'Renewal stops now. Access continues through the paid period.',
        steps: [
          'Cancel plan',
          'Keep paid access',
          'End access at period close',
        ],
        check: '',
      },
    },
  ];
  const stamp = (seconds: number) =>
    [Math.floor(seconds / 60), Math.floor(seconds % 60)]
      .map((n) => String(n).padStart(2, '0'))
      .join(':');
  function append(start: number, text: string) {
    if (!text?.trim() || !Number.isFinite(start)) return;
    const lines = $('lines'),
      follow = lines.scrollHeight - lines.clientHeight - lines.scrollTop < 50;
    const row = document.createElement('p'),
      time = document.createElement('time'),
      words = document.createElement('span');
    row.className = 'phrase';
    time.dateTime = `PT${Math.max(start, 0)}S`;
    time.textContent = stamp(start);
    words.textContent = text;
    row.append(time, words);
    lines.append(row);
    transcript.push(`[${time.textContent}] ${text}`);
    $('empty').hidden = true;
    lines.hidden = false;
    if (follow) lines.scrollTop = lines.scrollHeight;
    render();
  }
  function clearNotebook() {
    transcript.length = turn = 0;
    $('lines').replaceChildren();
    $('lines').hidden = true;
    $('empty').hidden = false;
    sketchEnabled = sketchBusy = false;
    sketchMessage = '';
    draw(null);
    notice();
  }
  const render = () =>
    renderView({
      phase,
      config,
      studio: !!studio,
      turn,
      count: transcript.length,
      modelBusy,
      exporting,
      sketchEnabled,
      sketchBusy,
      sketchMessage,
    });
  // The DOM, IPC and audio worklet are imperative edges. Commands compose Effects.
  const call = <A>(fn: () => Promise<A>) => io('desktop', fn);
  const describeCause = <E>(cause: Cause.Cause<E>) => {
    const error = Cause.squash(cause);
    return error instanceof Error ? error.message : String(error);
  };
  const run = <A, E>(effect: Effect.Effect<A, E>) =>
    Effect.runFork(
      effect.pipe(
        Effect.catchAllCause((cause) =>
          Effect.sync(() => {
            if (!Cause.isInterruptedOnly(cause)) notice(describeCause(cause));
          }),
        ),
      ),
    );
  const loadConfig = call(() => native().config()).pipe(
    Effect.match({
      onSuccess: (c) => {
        config = c;
      },
      onFailure: (e) => {
        config = {
          model: '',
          provider: null,
          ready: false,
          problem: e.message,
        };
      },
    }),
  );
  const chooseModel = Effect.gen(function* () {
    if (modelBusy || !['idle', 'finished'].includes(phase)) return;
    modelBusy = true;
    notice();
    render();
    yield* call(() => native().chooseModel()).pipe(
      Effect.zipRight(loadConfig),
      Effect.catchAll((e) => Effect.sync(() => notice(e.message))),
      Effect.ensuring(
        Effect.sync(() => {
          modelBusy = false;
          render();
        }),
      ),
    );
  });
  $('settings').onclick = () => run(chooseModel);
  const current = (s: Capture) => session === s && !s.invalid;
  const close = (s: Capture) => Scope.close(s.scope, Exit.void);
  const discardSession = (s: Capture, message = '') =>
    Effect.gen(function* () {
      if (!current(s)) return;
      phase = 'discarding';
      s.invalid = true;
      closeDialog();
      render();
      yield* Effect.all([close(s), call(() => native().discard())], {
        concurrency: 'unbounded',
      });
      session = null;
      clearNotebook();
      phase = 'idle';
      notice(message);
      render();
    });
  const finish = (s: Capture) =>
    Effect.gen(function* () {
      if (!current(s) || phase !== 'recording' || !s.mic) return;
      phase = 'finishing';
      closeDialog();
      render();
      yield* s.mic.flush.pipe(
        Effect.catchAll((e) =>
          Effect.sync(() => notice(e.message + ' Finishing accepted phrases.')),
        ),
      );
      if (!current(s)) return;
      yield* Effect.forEach([...s.pending], Fiber.await, { discard: true });
      if (!current(s)) return;
      yield* call(() => native().stop()).pipe(
        Effect.catchAll((e) => Effect.sync(() => notice(e.message))),
      );
      if (!current(s)) return;
      yield* close(s);
      sketchEnabled = false;
      phase = 'finished';
      render();
    });
  function acceptSegment(s: Capture, data: Segment) {
    if (!current(s) || !['recording', 'finishing'].includes(phase)) return;
    const push = s.serial
      .withPermits(1)(
        call(() =>
          native().push(
            data.pcm,
            data.start,
            sketchEnabled &&
              Number.isFinite(s.consentFrom) &&
              data.start >= s.consentFrom!,
          ),
        ),
      )
      .pipe(
        Effect.catchAll((e) =>
          Effect.sync(() => {
            if (current(s)) {
              notice(e.message);
              run(finish(s));
            }
          }),
        ),
      );
    const f = Effect.runSync(Effect.forkIn(push, s.scope));
    s.pending.add(f);
    f.addObserver(() => s.pending.delete(f));
    if (s.pending.size >= 5 && phase === 'recording') {
      notice(
        'Capture stopped so the model can catch up. Finishing accepted phrases.',
      );
      run(finish(s));
    }
  }
  function handleEvent(s: Capture, event: SessionEvent) {
    if (!current(s) || phase === 'finished') return;
    switch (event.type) {
      case 'line':
        append(event.start, event.text);
        break;
      case 'card':
        if (sketchEnabled) draw(event.card);
        break;
      case 'sketchError':
        sketchEnabled = false;
        sketchMessage = 'Sketches paused: ' + event.message;
        render();
        break;
      case 'error':
        notice(event.message);
        run(finish(s));
        break;
    }
  }
  const begin = Effect.gen(function* () {
    if (
      !(yield* call(() =>
        ask(
          'Room consent',
          'Start recording?',
          'Ask everyone before turning on the microphone. Speech is transcribed on this device. Cloud sketches require separate consent.',
          'Everyone agrees',
        ),
      )) ||
      phase !== 'idle'
    )
      return;
    clearNotebook();
    const s: Capture = {
      scope: yield* Scope.make(),
      serial: yield* Effect.makeSemaphore(1),
      pending: new Set(),
    };
    session = s;
    phase = 'warming';
    render();
    const setup = Effect.gen(function* () {
      yield* Effect.acquireRelease(
        Effect.sync(() => native().onEvent((e) => handleEvent(s, e))),
        (off) => Effect.sync(off),
      );
      yield* call(() => native().start());
      if (!current(s)) return;
      phase = 'permission';
      render();
      s.mic = yield* openMicrophone(
        (data) => acceptSegment(s, data),
        (reason) => {
          if (current(s)) {
            notice(reason);
            run(finish(s));
          }
        },
      );
      if (current(s)) {
        phase = 'recording';
        render();
      }
    }).pipe(Scope.extend(s.scope));
    const starting = yield* Effect.forkIn(setup, s.scope);
    const exit = yield* Fiber.await(starting);
    if (Exit.isFailure(exit) && current(s))
      yield* discardSession(
        s,
        'Could not start recording: ' + describeCause(exit.cause),
      );
  });
  const confirmDiscard = Effect.gen(function* () {
    const s = session;
    if (
      s &&
      (yield* call(() =>
        ask(
          'Session notebook',
          'Discard this session?',
          'This clears the transcript and sketch. To keep them, cancel and export the transcript first.',
          'Discard session',
          true,
        ),
      ))
    )
      yield* discardSession(s);
  });
  const toggleSketch = Effect.gen(function* () {
    const s = session,
      enable = !sketchEnabled;
    if (!s || phase !== 'recording' || sketchBusy) return;
    if (
      enable &&
      !(yield* call(() =>
        ask(
          'Separate consent',
          'Enable cloud sketches?',
          `New transcript text and the prior sketch will be sent to ${config.provider}. Audio stays on this device. Turning this off cannot recall text already shared.`,
          'Agree and enable',
        ),
      ))
    )
      return;
    if (!current(s) || phase !== 'recording') return;
    sketchBusy = true;
    render();
    yield* call(() => native().setSketch(enable)).pipe(
      Effect.match({
        onSuccess: () => {
          if (current(s) && phase === 'recording') {
            s.consentFrom = enable ? s.mic?.clock() : undefined;
            sketchEnabled = enable;
            sketchMessage = enable
              ? ''
              : 'Sketches are off. Previously shared text cannot be recalled.';
          }
        },
        onFailure: (e) => {
          if (current(s)) sketchMessage = e.message;
        },
      }),
      Effect.ensuring(
        Effect.sync(() => {
          if (current(s)) {
            sketchBusy = false;
            render();
          }
        }),
      ),
    );
  });
  $('toggle').onclick = () => run(toggleSketch);
  function nextTurn() {
    if (turn === sample.length) clearNotebook();
    const next = sample[turn++];
    append(next.start, next.text);
    draw(next.card);
    render();
  }
  $('primary').onclick = () => {
    if (phase === 'demo') nextTurn();
    else if (phase === 'idle') run(config.ready ? begin : chooseModel);
    else if (phase === 'recording' && session) run(finish(session));
    else if (phase === 'finished')
      transcript.length ? $('export').click() : run(confirmDiscard);
  };
  $('secondary').onclick = () => {
    if (phase === 'idle' || phase === 'demo') {
      clearNotebook();
      phase = phase === 'idle' ? 'demo' : 'idle';
      if (phase === 'demo') nextTurn();
      else render();
    } else if (['warming', 'permission'].includes(phase) && session)
      run(discardSession(session));
    else run(confirmDiscard);
  };
  const exportTranscript = Effect.gen(function* () {
    if ($('export').disabled) return;
    const text = transcript.join('\n') + '\n';
    exporting = true;
    render();
    const save = studio
      ? call(() => native().exportText(text))
      : Effect.scoped(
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
    yield* save.pipe(
      Effect.match({
        onSuccess: (saved) => {
          if (saved)
            $('status').textContent = 'Transcript exported as plain text.';
        },
        onFailure: (e) => notice(e.message),
      }),
      Effect.ensuring(
        Effect.sync(() => {
          exporting = false;
          $('export').disabled =
            !transcript.length || !['finished', 'demo'].includes(phase);
        }),
      ),
    );
  });
  $('export').onclick = () => run(exportTranscript);
  window.addEventListener('pagehide', () => {
    if (session) {
      const s = session;
      session = null;
      s.invalid = true;
      run(
        Effect.all([close(s), call(() => native().discard())], {
          concurrency: 'unbounded',
        }),
      );
    }
  });
  if (!studio) nextTurn();
  else {
    render();
    run(
      loadConfig.pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            phase = 'idle';
            render();
          }),
        ),
      ),
    );
  }
})();

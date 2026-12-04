import {
  Cause,
  Chunk,
  Effect,
  Exit,
  Fiber,
  FiberSet,
  Scope,
  Stream,
  SubscriptionRef,
} from 'effect';
import type { StudioConfig } from '../bridge.js';
import type { Card, StudioError } from '../domain.js';
import type { SessionEvent } from '../session.js';
import type { openMicrophone, Segment } from './microphone.js';

type Task<A> = Effect.Effect<A, StudioError>;
type Microphone = Effect.Effect.Success<ReturnType<typeof openMicrophone>>;
export interface NotebookPorts {
  readonly desktop: boolean;
  readonly config: Task<StudioConfig>;
  readonly chooseModel: Task<void>;
  readonly start: Task<void>;
  readonly stop: Task<void>;
  readonly discard: Task<void>;
  readonly push: (segment: Segment, share: boolean) => Task<void>;
  readonly setSketch: (enable: boolean) => Task<void>;
  readonly save: (text: string) => Task<boolean>;
  readonly listen: (
    onEvent: (e: SessionEvent) => Effect.Effect<void>,
  ) => Effect.Effect<void, never, Scope.Scope>;
  readonly microphone: (
    onSegment: (s: Segment) => Effect.Effect<void>,
    disconnect: (message: string) => Effect.Effect<void>,
  ) => Effect.Effect<Microphone, StudioError, Scope.Scope>;
  readonly ask: (
    label: string,
    title: string,
    body: string,
    accept: string,
    destructive?: boolean,
  ) => Effect.Effect<boolean>;
  readonly closeDialog: Effect.Effect<void>;
}
interface Capture {
  readonly scope: Scope.CloseableScope;
  readonly serial: Effect.Semaphore;
  readonly pending: FiberSet.FiberSet<void>;
}
type Lifecycle =
  | {
      readonly phase: 'loading' | 'idle' | 'demo';
      readonly capture?: undefined;
    }
  | {
      readonly phase: 'warming' | 'permission' | 'discarding' | 'finished';
      readonly capture: Capture;
    }
  | {
      readonly phase: 'recording' | 'finishing';
      readonly capture: Capture;
      readonly mic: Microphone;
    };
type Phrase = { readonly start: number; readonly text: string };
export interface Notebook {
  readonly lifecycle: Lifecycle;
  readonly config: StudioConfig;
  readonly desktop: boolean;
  readonly lines: Chunk.Chunk<Phrase>;
  readonly card: Card | null;
  readonly followUp: { readonly card: Card; readonly answer: string | null } | null;
  readonly presenting: boolean;
  readonly notice: string;
  readonly modelBusy: boolean;
  readonly exporting: boolean;
  readonly exported: boolean;
  readonly consentFrom: number | null;
  readonly sketchRequest: symbol | null;
  readonly sketchMessage: string;
}
const emptyConfig: StudioConfig = {
  model: '',
  ready: false,
  provider: null,
  problem: '',
};
const emptyPages = {
  lines: Chunk.empty<Phrase>(),
  card: null,
  followUp: null,
  presenting: false,
  notice: '',
  exported: false,
  consentFrom: null,
  sketchRequest: null,
  sketchMessage: '',
};
const sample = [
  {
    start: 0,
    text: 'Canceling a plan should stop the next renewal. We shouldn’t charge them again.',
    card: {
      read: 'Renewal is clear. Access is not.',
      fork: { term: 'Canceling a plan', alternatives: ['Stop renewal and end access now', 'Stop renewal but keep paid access'] as const },
      steps: ['Cancel plan', 'Turn off renewal'],
      check: 'Does access end immediately, or at the end of the paid period?',
    },
  },
  {
    start: 7,
    text: 'Right, but keep their access until the end of the period they’ve already paid for.',
    card: {
      read: 'Renewal stops now. Access continues through the paid period.',
      steps: ['Cancel plan', 'Keep paid access', 'End access at period close'],
      check: '',
    },
  },
];
function nextTurn(n: Notebook): Notebook {
  const page = n.lines.length === sample.length ? { ...n, ...emptyPages } : n;
  const { start, text, card } = sample[page.lines.length];
  return {
    ...page,
    lines: Chunk.append(page.lines, { start, text }),
    card: { ...card, source: text },
    exported: false,
  };
}
export const stamp = (seconds: number) =>
  [Math.floor(seconds / 60), Math.floor(seconds % 60)]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
export const canExport = (n: Notebook) =>
  !n.exporting &&
  !!n.lines.length &&
  (n.lifecycle.phase === 'finished' || n.lifecycle.phase === 'demo');
const close = (c: Capture) => Scope.close(c.scope, Exit.void);
const describeCause = <E>(cause: Cause.Cause<E>) => {
  const e = Cause.squash(cause);
  return e instanceof Error ? e.message : String(e);
};

export const makeNotebook = (ports: NotebookPorts) =>
  Effect.gen(function* () {
    const initial: Notebook = {
      ...emptyPages,
      desktop: ports.desktop,
      config: emptyConfig,
      modelBusy: false,
      exporting: false,
      lifecycle: { phase: ports.desktop ? 'loading' : 'demo' },
    };
    const state = yield* SubscriptionRef.make(
      ports.desktop ? initial : nextTurn(initial),
    );
    const read = SubscriptionRef.get(state);
    type Transition = (n: Notebook) => Notebook;
    // A command may start its external work only if it won this transition.
    const change = (f: Transition) =>
      SubscriptionRef.modify(state, (n) => {
        const next = f(n);
        return [n !== next, next] as const;
      });
    const active = (n: Notebook, c: Capture) =>
      n.lifecycle.capture === c &&
      n.lifecycle.phase !== 'discarding' &&
      n.lifecycle.phase !== 'finished';
    const changeActive = (c: Capture, f: Transition) =>
      change((n) => (active(n, c) ? f(n) : n));
    const report = (message: string) =>
      change((n) => ({ ...n, notice: message })).pipe(Effect.asVoid);
    const loadConfig = ports.config.pipe(
      Effect.catchAll((e) =>
        Effect.succeed({ ...emptyConfig, problem: e.message }),
      ),
    );
    const initialize = ports.desktop
      ? Effect.flatMap(loadConfig, (config) =>
          change((n) =>
            n.lifecycle.phase === 'loading'
              ? { ...n, config, lifecycle: { phase: 'idle' } }
              : n,
          ),
        )
      : Effect.void;
    const chooseModel = Effect.gen(function* () {
      if (
        !(yield* change((n) =>
          !n.modelBusy && ['idle', 'finished'].includes(n.lifecycle.phase)
            ? { ...n, modelBusy: true, notice: '', exported: false }
            : n,
        ))
      )
        return;
      yield* ports.chooseModel.pipe(
        Effect.zipRight(loadConfig),
        Effect.flatMap((config) => change((n) => ({ ...n, config }))),
        Effect.catchAll((e) => report(e.message)),
        Effect.ensuring(change((n) => ({ ...n, modelBusy: false }))),
      );
    });
    const discard = (c: Capture, notice = '') =>
      Effect.gen(function* () {
        if (
          !(yield* change((n) =>
            n.lifecycle.capture === c && n.lifecycle.phase !== 'discarding'
              ? { ...n, lifecycle: { phase: 'discarding', capture: c } }
              : n,
          ))
        )
          return;
        yield* ports.closeDialog;
        yield* Effect.all([close(c), ports.discard], {
          concurrency: 'unbounded',
        });
        yield* change((n) => ({
          ...n,
          ...emptyPages,
          notice,
          lifecycle: { phase: 'idle' },
        }));
      });
    const finish = (c: Capture, notice?: string) =>
      Effect.gen(function* () {
        const lifecycle = (yield* read).lifecycle;
        if (lifecycle.phase !== 'recording' || lifecycle.capture !== c) return;
        if (
          !(yield* change((n) =>
            n.lifecycle === lifecycle
              ? {
                  ...n,
                  notice: notice ?? n.notice,
                  lifecycle: { ...lifecycle, phase: 'finishing' },
                }
              : n,
          ))
        )
          return;
        yield* ports.closeDialog;
        yield* lifecycle.mic.flush.pipe(
          Effect.catchAll((e) =>
            changeActive(c, (n) => ({
              ...n,
              notice: e.message + ' Finishing accepted phrases.',
            })),
          ),
        );
        yield* FiberSet.awaitEmpty(c.pending);
        if (!active(yield* read, c)) return;
        yield* ports.stop.pipe(
          Effect.catchAll((e) =>
            changeActive(c, (n) => ({ ...n, notice: e.message })),
          ),
        );
        yield* close(c);
        yield* changeActive(c, (n) => ({
          ...n,
          consentFrom: null,
          sketchRequest: null,
          lifecycle: { phase: 'finished', capture: c },
        }));
      });
    const interruptedCapture = (c: Capture, notice: string) =>
      Effect.gen(function* () {
        if (yield* changeActive(c, (n) => ({ ...n, notice }))) yield* finish(c);
      });
    const acceptSegment = (c: Capture, segment: Segment) =>
      Effect.gen(function* () {
        const { lifecycle } = yield* read;
        if (
          lifecycle.capture !== c ||
          !(lifecycle.phase === 'recording' || lifecycle.phase === 'finishing')
        )
          return;
        const push = c.serial.withPermits(1)(
          Effect.gen(function* () {
            const n = yield* read;
            if (!active(n, c)) return;
            yield* ports.push(
              segment,
              n.consentFrom !== null &&
                Number.isFinite(n.consentFrom) &&
                segment.start >= n.consentFrom,
            );
          }),
        );
        // The drain must not run inside a push fiber: finish waits for that set to empty.
        yield* FiberSet.run(
          c.pending,
          push.pipe(
            Effect.catchAll((e) =>
              Effect.forkDaemon(interruptedCapture(c, e.message)).pipe(
                Effect.asVoid,
              ),
            ),
          ),
        );
        if ((yield* FiberSet.size(c.pending)) >= 5)
          yield* finish(
            c,
            'Capture stopped so the model can catch up. Finishing accepted phrases.',
          );
      });
    const event = (c: Capture, e: SessionEvent) =>
      e.type === 'error'
        ? interruptedCapture(c, e.message)
        : changeActive(c, (n) => {
            switch (e.type) {
              case 'line':
                return e.text?.trim() && Number.isFinite(e.start)
                  ? {
                      ...n,
                      lines: Chunk.append(n.lines, {
                        start: e.start,
                        text: e.text,
                      }),
                    }
                  : n;
              case 'card':
                return n.consentFrom !== null ? { ...n, card: e.card } : n;
              case 'sketchError':
                return {
                  ...n,
                  consentFrom: null,
                  sketchRequest: null,
                  sketchMessage: 'Sketches paused: ' + e.message,
                };
              default:
                return n;
            }
          }).pipe(Effect.asVoid);
    const begin = Effect.gen(function* () {
      if (
        !(yield* ports.ask(
          'Room consent',
          'Start recording?',
          'Ask everyone before turning on the microphone. Speech is transcribed on this device. Cloud sketches require separate consent.',
          'Everyone agrees',
        ))
      )
        return;
      const scope = yield* Scope.make();
      const c: Capture = {
        scope,
        serial: yield* Effect.makeSemaphore(1),
        pending: yield* Scope.extend(FiberSet.make<void>(), scope),
      };
      if (
        !(yield* change((n) =>
          n.lifecycle.phase === 'idle' && !n.modelBusy && n.config.ready
            ? {
                ...n,
                ...emptyPages,
                lifecycle: { phase: 'warming', capture: c },
              }
            : n,
        ))
      )
        return yield* close(c);
      const setup = Effect.gen(function* () {
        yield* ports.listen((e) => event(c, e));
        yield* ports.start;
        if (
          !(yield* changeActive(c, (n) => ({
            ...n,
            lifecycle: { phase: 'permission', capture: c },
          })))
        )
          return;
        const mic = yield* ports.microphone(
          (data) => acceptSegment(c, data),
          (reason) => interruptedCapture(c, reason),
        );
        yield* changeActive(c, (n) => ({
          ...n,
          lifecycle: { phase: 'recording', capture: c, mic },
        }));
      }).pipe(Scope.extend(scope));
      const starting = yield* Effect.forkIn(setup, scope);
      const exit = yield* Fiber.await(starting);
      if (Exit.isFailure(exit) && active(yield* read, c))
        yield* discard(
          c,
          'Could not start recording: ' + describeCause(exit.cause),
        );
    });
    const toggleSketch = Effect.gen(function* () {
      const before = yield* read;
      const { lifecycle, config } = before;
      if (
        lifecycle.phase !== 'recording' ||
        before.sketchRequest !== null ||
        !config.provider
      )
        return;
      const enable = before.consentFrom === null;
      const request = Symbol('sketch request');
      if (
        enable &&
        !(yield* ports.ask(
          'Separate consent',
          'Enable cloud sketches?',
          `New phrases go to ${config.provider} with up to two earlier phrases from this opt-in and the prior sketch. Audio stays on this device. Turning this off cannot recall text already shared.`,
          'Agree and enable',
        ))
      )
        return;
      if (
        !(yield* change((n) =>
          n.lifecycle === lifecycle &&
          n.sketchRequest === null &&
          n.consentFrom === before.consentFrom
            ? { ...n, sketchRequest: request }
            : n,
        ))
      )
        return;
      yield* ports.setSketch(enable).pipe(
        Effect.matchEffect({
          onSuccess: () =>
            change((n) =>
              n.lifecycle === lifecycle && n.sketchRequest === request
                ? {
                    ...n,
                    sketchRequest: null,
                    consentFrom: enable ? lifecycle.mic.clock() : null,
                    sketchMessage: enable
                      ? ''
                      : 'Sketches are off. Previously shared text cannot be recalled.',
                  }
                : n,
            ),
          onFailure: (e) =>
            change((n) =>
              n.lifecycle === lifecycle && n.sketchRequest === request
                ? { ...n, sketchRequest: null, sketchMessage: e.message }
                : n,
            ),
        }),
      );
    });
    const exportTranscript = Effect.gen(function* () {
      const n = yield* read;
      if (
        !(yield* change((s) =>
          s.lines === n.lines && canExport(s) ? { ...s, exporting: true } : s,
        ))
      )
        return;
      const text =
        Array.from(n.lines, (p) => `[${stamp(p.start)}] ${p.text}`).join('\n') +
        '\n';
      yield* ports.save(text).pipe(
        Effect.flatMap((saved) =>
          change((s) =>
            saved && s.lines === n.lines ? { ...s, exported: true } : s,
          ),
        ),
        Effect.catchAll((e) => report(e.message)),
        Effect.ensuring(change((s) => ({ ...s, exporting: false }))),
      );
    });
    const confirmDiscard = (c: Capture) =>
      Effect.gen(function* () {
        if (
          yield* ports.ask(
            'Session notebook',
            'Discard this session?',
            'This clears the transcript, sketch and room’s wording. To keep the transcript, cancel and export it first.',
            'Discard session',
            true,
          )
        )
          yield* discard(c);
      });
    const primary = Effect.gen(function* () {
      const n = yield* read;
      if (n.modelBusy) return;
      switch (n.lifecycle.phase) {
        case 'demo':
          yield* change((s) =>
            s.lifecycle.phase === 'demo' ? nextTurn(s) : s,
          );
          break;
        case 'idle':
          yield* n.config.ready ? begin : chooseModel;
          break;
        case 'recording':
          yield* finish(n.lifecycle.capture);
          break;
        case 'finished':
          yield* n.lines.length
            ? exportTranscript
            : confirmDiscard(n.lifecycle.capture);
          break;
      }
    });
    const secondary = Effect.gen(function* () {
      const n = yield* read;
      if (n.modelBusy) return;
      switch (n.lifecycle.phase) {
        case 'idle':
          yield* change((s) =>
            s.lifecycle === n.lifecycle
              ? nextTurn({ ...s, ...emptyPages, lifecycle: { phase: 'demo' } })
              : s,
          );
          break;
        case 'demo':
          yield* change((s) =>
            s.lifecycle === n.lifecycle && s.desktop
              ? { ...s, ...emptyPages, lifecycle: { phase: 'idle' } }
              : s,
          );
          break;
        case 'warming':
        case 'permission':
          yield* discard(n.lifecycle.capture);
          break;
        case 'recording':
        case 'finishing':
        case 'finished':
          yield* confirmDiscard(n.lifecycle.capture);
          break;
      }
    });
    const shutdown = Effect.gen(function* () {
      yield* ports.closeDialog;
      const { capture } = (yield* read).lifecycle;
      if (capture) yield* discard(capture);
    });
    return {
      read,
      changes: state.changes.pipe(Stream.changes),
      report,
      initialize,
      primary,
      secondary,
      chooseModel,
      toggleSketch,
      exportTranscript,
      shutdown,
      // Follow-ups stay in the renderer; they are neither transcript nor provider context.
      pinQuestion: (expected: Card) => change((n) =>
        !n.presenting && !n.followUp && n.card === expected && expected.check
          ? { ...n, followUp: { card: expected, answer: null } }
          : n,
      ),
      recordWording: (expected: Card, input: string) => change((n) => {
        const answer = input.trim();
        if (
          n.presenting ||
          n.followUp?.answer ||
          (n.followUp?.card ?? n.card) !== expected ||
          !answer ||
          answer.length > 220
        )
          return n;
        return { ...n, followUp: { card: expected, answer } };
      }),
      removeFollowUp: (expected: Notebook['followUp']) => change((n) =>
        !n.presenting && expected && n.followUp === expected
          ? { ...n, followUp: null }
          : n,
      ),
      togglePresent: change((n) =>
        n.card ? { ...n, presenting: !n.presenting } : n,
      ),
      leavePresentation: change((n) =>
        n.presenting ? { ...n, presenting: false } : n,
      ),
    };
  });

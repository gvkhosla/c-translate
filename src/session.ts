import { Effect, Either, Fiber, Queue } from 'effect';
import { failure, type Card, type StudioError } from './domain.js';
export type { Card } from './domain.js';
export type SessionEvent =
  | { type: 'line'; start: number; text: string }
  | { type: 'card'; card: Card }
  | { type: 'error' | 'sketchError'; message: string };
export interface SessionDeps {
  decode: (pcm: Int16Array) => Effect.Effect<string, StudioError>;
  sketch: (
    notes: string,
    prior: Card | null,
  ) => Effect.Effect<Card | null, StudioError>;
  onEvent: (event: SessionEvent) => void;
}
export const MAX_PENDING_PHRASES = 5;
const MAX_WAITING_SKETCHES = 5;
type Phrase = { pcm: Int16Array; start: number; consent: number | undefined };

/** A recording owns both workers. Scope closure interrupts even an unfinished drain. */
export const createSession = (deps: SessionDeps) =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const audio = yield* Queue.bounded<Phrase | null>(MAX_PENDING_PHRASES + 1);
    let outstanding = 0,
      accepting = true,
      discarded = false,
      version = 0;
    let cloud:
      | {
          epoch: number;
          notes: Queue.Queue<string>;
          fiber: Fiber.RuntimeFiber<void>;
        }
      | undefined;
    const disable = Effect.suspend(() => {
      const old = cloud;
      cloud = undefined;
      return old ? Fiber.interrupt(old.fiber).pipe(Effect.asVoid) : Effect.void;
    });
    const setSketch = (enabled: boolean) =>
      Effect.gen(function* () {
        if (!accepting) return;
        if (!enabled) {
          yield* disable;
          return;
        }
        if (cloud) return;
        const epoch = ++version,
          notes = yield* Queue.bounded<string>(MAX_WAITING_SKETCHES);
        const task = Effect.gen(function* () {
          let prior: Card | null = null;
          for (;;) {
            const text = yield* Queue.take(notes);
            if (cloud?.epoch !== epoch) return;
            const result: Either.Either<Card | null, StudioError> =
              yield* Effect.either(deps.sketch(text, prior));
            if (cloud?.epoch !== epoch) return;
            if (result._tag === 'Left') {
              cloud = undefined;
              deps.onEvent({
                type: 'sketchError',
                message: result.left.message,
              });
              return;
            }
            if (result.right) {
              prior = result.right;
              deps.onEvent({ type: 'card', card: prior });
            }
          }
        });
        cloud = { epoch, notes, fiber: yield* Effect.forkIn(task, scope) };
      });
    const decoder = yield* Effect.forkScoped(
      Effect.gen(function* () {
        for (;;) {
          const phrase = yield* Queue.take(audio);
          if (!phrase || discarded) return;
          const result = yield* Effect.either(deps.decode(phrase.pcm));
          outstanding--;
          if (discarded) return;
          if (result._tag === 'Left') {
            deps.onEvent({ type: 'error', message: result.left.message });
            continue;
          }
          const text = result.right.trim();
          if (!text) continue;
          deps.onEvent({ type: 'line', start: phrase.start, text });
          if (
            cloud &&
            cloud.epoch === phrase.consent &&
            !cloud.notes.unsafeOffer(text)
          ) {
            yield* disable;
            deps.onEvent({
              type: 'sketchError',
              message:
                'Sketch backlog full. Sketches paused; transcription continues.',
            });
          }
        }
      }),
    );
    const push = (pcm: Int16Array, start: number, shareable = true) =>
      Effect.suspend(() => {
        if (!accepting)
          return Effect.fail(
            failure('recording', 'Recording session is closed.'),
          );
        if (outstanding >= MAX_PENDING_PHRASES)
          return Effect.fail(
            failure(
              'recording',
              `Local decoding backlog full (${MAX_PENDING_PHRASES} phrases). Phrase not accepted.`,
            ),
          );
        outstanding++;
        audio.unsafeOffer({
          pcm: pcm.slice(),
          start,
          consent: shareable ? cloud?.epoch : undefined,
        });
        return Effect.void;
      });
    const stop = Effect.gen(function* () {
      if (accepting) {
        accepting = false;
        yield* disable;
        audio.unsafeOffer(null);
      }
      yield* Fiber.await(decoder);
    });
    const discard = Effect.gen(function* () {
      discarded = true;
      accepting = false;
      yield* Queue.takeAll(audio);
      yield* Fiber.interrupt(decoder);
      yield* disable;
    });
    yield* Effect.addFinalizer(() => discard);
    return { push, setSketch, stop, discard };
  });
export type Session = Effect.Effect.Success<ReturnType<typeof createSession>>;

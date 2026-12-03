import { Effect, Fiber, Queue, Ref } from 'effect';
import { failure, type Card, type StudioError } from './domain.js';
import { makeSketchLane, type Consent } from './sketch-lane.js';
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
    recent: readonly string[],
  ) => Effect.Effect<Card | null, StudioError>;
  onEvent: (event: SessionEvent) => Effect.Effect<void>;
}
export const MAX_PENDING_PHRASES = 5;
type Phrase = { pcm: Int16Array; start: number; consent: Consent | undefined };

/** Only admission is serialized; never hold the gate while draining local or cloud work. */
export const createSession = (deps: SessionDeps) =>
  Effect.gen(function* () {
    const gate = yield* Effect.makeSemaphore(1),
      phase = yield* Ref.make<'open' | 'stopped' | 'discarded'>('open'),
      pending = yield* Ref.make(0);
    const audio = yield* Queue.bounded<Phrase | null>(MAX_PENDING_PHRASES + 1),
      sketch = yield* makeSketchLane(deps.sketch, deps.onEvent);
    const decoder = yield* Effect.forkScoped(
      Effect.gen(function* () {
        for (;;) {
          const phrase = yield* Queue.take(audio);
          if (!phrase) return;
          const result = yield* Effect.either(deps.decode(phrase.pcm));
          yield* Ref.update(pending, (n) => n - 1);
          if ((yield* Ref.get(phase)) === 'discarded') return;
          if (result._tag === 'Left') {
            yield* deps.onEvent({
              type: 'error',
              message: result.left.message,
            });
            continue;
          }
          const text = result.right.trim();
          if (text) {
            yield* deps.onEvent({ type: 'line', start: phrase.start, text });
            yield* sketch.submit(text, phrase.consent);
          }
        }
      }),
    );
    const push = (pcm: Int16Array, start: number, shareable = true) =>
      gate.withPermits(1)(
        Effect.uninterruptible(
          Effect.gen(function* () {
            if ((yield* Ref.get(phase)) !== 'open')
              return yield* Effect.fail(
                failure('recording', 'Recording session is closed.'),
              );
            if ((yield* Ref.get(pending)) >= MAX_PENDING_PHRASES)
              return yield* Effect.fail(
                failure(
                  'recording',
                  `Local decoding backlog full (${MAX_PENDING_PHRASES} phrases). Phrase not accepted.`,
                ),
              );
            const consent = shareable ? yield* sketch.consent : undefined;
            yield* Ref.update(pending, (n) => n + 1);
            yield* Queue.offer(audio, { pcm: pcm.slice(), start, consent });
          }),
        ),
      );
    const setSketch = (on: boolean) =>
      gate.withPermits(1)(
        Effect.gen(function* () {
          if ((yield* Ref.get(phase)) === 'open')
            yield* on ? sketch.on : sketch.off;
        }),
      );
    const seal = gate.withPermits(1)(
      Effect.gen(function* () {
        if ((yield* Ref.get(phase)) === 'open') {
          yield* Ref.set(phase, 'stopped');
          yield* sketch.off;
          yield* Queue.offer(audio, null);
        }
      }),
    );
    const stop = Effect.zipRight(seal, Fiber.await(decoder)).pipe(
      Effect.asVoid,
    );
    const discard = gate.withPermits(1)(
      Effect.gen(function* () {
        yield* Ref.set(phase, 'discarded');
        yield* Queue.takeAll(audio);
        yield* Fiber.interrupt(decoder);
        yield* sketch.off;
      }),
    );
    yield* Effect.addFinalizer(() => discard);
    return { push, setSketch, stop, discard };
  });
export type Session = Effect.Effect.Success<ReturnType<typeof createSession>>;

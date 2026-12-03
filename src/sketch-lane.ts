import { Effect, Fiber, Queue, Ref } from 'effect';
import type { Card, StudioError } from './domain.js';
import type { SessionEvent } from './session.js';

// A fresh capability per opt-in. PCM captures the capability, never the text history.
export type Consent = symbol;
interface Lane {
  consent: Consent;
  queue: Queue.Queue<string>;
  worker: Fiber.RuntimeFiber<void>;
}
export const makeSketchLane = (
  sketch: (
    notes: string,
    prior: Card | null,
  ) => Effect.Effect<Card | null, StudioError>,
  emit: (e: SessionEvent) => Effect.Effect<void>,
) =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope,
      active = yield* Ref.make<Lane | null>(null);
    const detach = (consent?: Consent) =>
      Ref.modify(active, (lane) =>
        lane && (consent === undefined || lane.consent === consent)
          ? [lane, null]
          : [null, lane],
      );
    const off = detach().pipe(
      Effect.flatMap((lane) =>
        lane ? Fiber.interrupt(lane.worker).pipe(Effect.asVoid) : Effect.void,
      ),
    );
    const on = Effect.gen(function* () {
      if (yield* Ref.get(active)) return;
      const consent = Symbol(),
        queue = yield* Queue.dropping<string>(5),
        prior = yield* Ref.make<Card | null>(null);
      const worker = yield* Effect.forkIn(
        Effect.gen(function* () {
          for (;;) {
            const text = yield* Queue.take(queue);
            if ((yield* Ref.get(active))?.consent !== consent) return;
            const answer = yield* Effect.either(
              sketch(text, yield* Ref.get(prior)),
            );
            if ((yield* Ref.get(active))?.consent !== consent) return;
            if (answer._tag === 'Left') {
              if (yield* detach(consent))
                yield* emit({
                  type: 'sketchError',
                  message: answer.left.message,
                });
              return;
            }
            if (answer.right) {
              yield* Ref.set(prior, answer.right);
              yield* emit({ type: 'card', card: answer.right });
            }
          }
        }),
        scope,
      );
      yield* Ref.set(active, { consent, queue, worker });
    });
    const submit = (text: string, consent: Consent | undefined) =>
      Effect.gen(function* () {
        const lane = yield* Ref.get(active);
        if (!lane || consent !== lane.consent) return;
        if (yield* Queue.offer(lane.queue, text)) return;
        if (yield* detach(consent)) {
          yield* Fiber.interrupt(lane.worker);
          yield* emit({
            type: 'sketchError',
            message:
              'Sketch backlog full. Sketches paused; transcription continues.',
          });
        }
      });
    return {
      on,
      off,
      submit,
      consent: Ref.get(active).pipe(Effect.map((lane) => lane?.consent)),
    };
  });

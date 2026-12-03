import { Effect, Queue } from 'effect';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeSketchLane } from './sketch-lane.js';

test(
  'nearby phrases survive a no-change reply but never a new opt-in',
  { timeout: 3000 },
  () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const received = yield* Queue.unbounded<readonly string[]>();
          const lane = yield* makeSketchLane(
            (_text, _prior, recent) =>
              Queue.offer(received, recent).pipe(Effect.as(null)),
            () => Effect.void,
          );
          yield* lane.on;
          const epoch = yield* lane.consent;
          for (const [phrase, expected] of [
            ['our term: release', []],
            ['billing release', ['our term: release']],
            ['support release', ['our term: release', 'billing release']],
            ['which release?', ['billing release', 'support release']],
          ] as const) {
            yield* lane.submit(phrase, epoch);
            assert.deepEqual(yield* Queue.take(received), expected);
          }
          yield* lane.off;
          yield* lane.on;
          yield* lane.submit('stale', epoch);
          yield* lane.submit('fresh', yield* lane.consent);
          assert.deepEqual(yield* Queue.take(received), []);
        }),
      ),
    ),
);

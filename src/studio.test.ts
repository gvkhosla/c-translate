import { FileSystem } from '@effect/platform/FileSystem';
import { Deferred, Effect, Exit, Fiber, type Scope } from 'effect';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { failure } from './domain.js';
import { DesktopPlatform } from './platform.js';
import type { SessionEvent } from './session.js';
import { makeStudio } from './studio.js';
import { makeStudioSettings } from './studio-settings.js';

const run = <A, E>(
  program: Effect.Effect<A, E, DesktopPlatform | Scope.Scope>,
) =>
  Effect.runPromise(
    Effect.scoped(program).pipe(Effect.provide(DesktopPlatform)),
  );
const fixture = (warmup = Effect.void) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    const model = join(dir, 'model.bin');
    yield* fs.writeFileString(model, '');
    const settings = yield* makeStudioSettings(
      [join(dir, 'worker'), join(dir, 'addon')],
      join(dir, 'preference'),
      () => [model],
      null,
    );
    const events: SessionEvent[] = [];
    let workers = 0;
    const studio = yield* makeStudio(
      settings,
      (path) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            assert.equal(path, model);
            workers++;
            return { decode: () => Effect.succeed('a phrase') };
          }),
          () =>
            Effect.sync(() => {
              workers--;
            }),
        ).pipe(Effect.tap(() => warmup)),
      (event) =>
        Effect.sync(() => {
          events.push(event);
        }),
    );
    return { dir, events, studio, workers: () => workers };
  });

test(
  'model setup refuses competing commands, releasing its reservation on interrupt, failure or cancel',
  { timeout: 3000 },
  () =>
    run(
      Effect.gen(function* () {
        const { studio, dir } = yield* fixture();
        const opened = yield* Deferred.make<void>();
        const picker = yield* Effect.fork(
          studio.chooseModel(
            Deferred.succeed(opened, undefined).pipe(
              Effect.zipRight(Effect.never),
            ),
          ),
        );
        yield* Deferred.await(opened);
        assert.equal(
          (yield* Effect.flip(studio.start)).message,
          'Model setup in progress.',
        );
        const mustNotOpen = Effect.dieMessage(
          'dialog opened during competing operation',
        );
        assert.equal(
          (yield* Effect.flip(studio.chooseModel(mustNotOpen))).message,
          'Finish the current operation before choosing a model.',
        );
        yield* Fiber.interrupt(picker);
        const cancelled = failure('dialog', 'dialog failed');
        assert.equal(
          yield* Effect.flip(studio.chooseModel(Effect.fail(cancelled))),
          cancelled,
        );
        yield* studio.chooseModel(Effect.succeed(''));
        assert.equal((yield* studio.config).model, 'model.bin');
        yield* studio.start;
        assert.equal(
          (yield* Effect.flip(studio.chooseModel(mustNotOpen))).message,
          'Finish the current operation before choosing a model.',
        );
        yield* studio.stop;
        assert.equal(yield* studio.confirmClose, false);
        const picked = join(dir, 'picked.bin');
        yield* (yield* FileSystem).writeFileString(picked, '');
        yield* studio.chooseModel(Effect.succeed(picked));
        assert.equal((yield* studio.config).model, 'picked.bin');
      }),
    ),
);

test(
  'a warming studio rejects setup and duplicate start; discard releases the worker and permits restart',
  { timeout: 3000 },
  () =>
    run(
      Effect.gen(function* () {
        const warming = yield* Deferred.make<void>();
        const ready = yield* Deferred.make<void>();
        const { studio, workers } = yield* fixture(
          Deferred.succeed(warming, undefined).pipe(
            Effect.zipRight(Deferred.await(ready)),
          ),
        );
        const first = yield* Effect.fork(studio.start);
        yield* Deferred.await(warming);
        assert.equal(yield* studio.confirmClose, true);
        assert.equal(
          (yield* Effect.flip(
            studio.chooseModel(
              Effect.dieMessage('dialog opened during warmup'),
            ),
          )).message,
          'Finish the current operation before choosing a model.',
        );
        assert.equal((yield* Effect.flip(studio.start)).operation, 'recording');
        yield* studio.discard;
        assert.equal(workers(), 0);
        yield* Deferred.succeed(ready, undefined);
        yield* studio.start;
        assert(Exit.isFailure(yield* Fiber.await(first)));
        yield* studio.stop;
      }),
    ),
);

test('studio keeps close confirmation after cancelled or failed export until export succeeds or the notebook is discarded', () =>
  run(
    Effect.gen(function* () {
      const { studio, events, dir, workers } = yield* fixture();
      assert.equal(yield* studio.confirmClose, false);
      yield* studio.start;
      assert.equal(yield* studio.confirmClose, true);
      yield* studio.push(Int16Array.of(1), 0, true);
      yield* studio.stop;
      assert.equal(workers(), 0);
      assert.deepEqual(events, [{ type: 'line', start: 0, text: 'a phrase' }]);
      assert.equal(yield* studio.confirmClose, true);
      assert.equal(
        yield* studio.exportText('a phrase', Effect.succeed(undefined)),
        false,
      );
      yield* Effect.flip(studio.exportText('a phrase', Effect.succeed(dir)));
      assert.equal(yield* studio.confirmClose, true);
      const path = join(dir, 'export.txt');
      assert.equal(
        yield* studio.exportText('a phrase', Effect.succeed(path)),
        true,
      );
      const fs = yield* FileSystem;
      assert.equal(yield* fs.readFileString(path), 'a phrase');
      assert.equal((yield* fs.stat(path)).mode & 0o777, 0o600);
      assert.equal(yield* studio.confirmClose, false);
      yield* studio.start;
      yield* studio.push(Int16Array.of(2), 1, false);
      yield* studio.stop;
      assert.equal(yield* studio.confirmClose, true);
      yield* studio.start;
      assert.equal(workers(), 1);
      yield* studio.discard;
      assert.equal(workers(), 0);
      assert.equal(yield* studio.confirmClose, false);
    }),
  ));

test('studio rejects malformed command payloads before recording, sketching or opening a dialog', () =>
  run(
    Effect.gen(function* () {
      const { studio } = yield* fixture();
      for (const [pcm, start] of [
        [[], 0],
        [new Int16Array(0), 0],
        [new Int16Array(320001), 0],
        [Int16Array.of(1), NaN],
        [Int16Array.of(1), -1],
      ]) {
        assert.equal(
          (yield* Effect.flip(studio.push(pcm, start, true))).message,
          'Invalid audio segment.',
        );
      }
      for (const on of [true, 'yes', 1]) {
        assert.equal(
          (yield* Effect.flip(studio.setSketch(on))).message,
          'Install and sign in to a supported sketch CLI first.',
        );
      }
      for (const text of [null, 'x'.repeat(16_000_001)]) {
        assert.equal(
          (yield* Effect.flip(
            studio.exportText(
              text,
              Effect.dieMessage('invalid export opened dialog'),
            ),
          )).message,
          'Invalid export.',
        );
      }
    }),
  ));

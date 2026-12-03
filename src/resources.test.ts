import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Deferred, Effect, Exit, Fiber } from 'effect';
import { makeRecordings } from './recordings.js';
import { downloadModel } from './model.js';
import { parseSketch } from './domain.js';
import type { SessionDeps } from './session.js';

test(
  'discard during warmup interrupts start, releases acquired resources, and permits restart',
  { timeout: 3000 },
  () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          let releases = 0,
            opens = 0;
          const warming = yield* Deferred.make<void>();
          const host = yield* makeRecordings(
            Effect.gen(function* () {
              yield* Effect.acquireRelease(
                Effect.sync(() => ++opens),
                () =>
                  Effect.sync(() => {
                    releases++;
                  }),
              );
              if (opens === 1) {
                yield* Deferred.succeed(warming, undefined);
                yield* Effect.never;
              }
              return {
                decode: () => Effect.succeed('hello'),
                sketch: () => Effect.succeed(null),
                onEvent: () => {},
              } satisfies SessionDeps;
            }),
          );
          const first = yield* Effect.fork(host.start);
          yield* Deferred.await(warming);
          yield* host.discard;
          assert(Exit.isFailure(yield* Fiber.await(first)));
          assert.equal(releases, 1);
          yield* host.start;
          yield* host.stop;
          assert.equal(releases, 2);
          assert.equal(yield* host.active, false);
        }),
      ),
    ),
);

test('verified download commits atomically; checksum failure preserves installed model and cleans partial', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'studio-model-test-'));
  try {
    const bytes = 'fixture';
    const spec = {
      url: 'data:application/octet-stream,' + bytes,
      name: 'model.bin',
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
    const progress: number[] = [];
    const path = await Effect.runPromise(
      downloadModel(dir, (v) => progress.push(v), spec),
    );
    assert.equal(await readFile(path, 'utf8'), bytes);
    assert.equal(progress.at(-1), -1);
    await writeFile(path, 'previous');
    await assert.rejects(
      Effect.runPromise(
        downloadModel(dir, () => {}, { ...spec, sha256: 'bad' }),
      ),
      /verification failed/i,
    );
    assert.equal(await readFile(path, 'utf8'), 'previous');
    assert.deepEqual(await readdir(dir), ['model.bin']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test('sketch schema accepts no-change and rejects malformed provider data', async () => {
  assert.equal(await Effect.runPromise(parseSketch('null')), null);
  await assert.rejects(
    Effect.runPromise(parseSketch('{"read":"guess","steps":[],"check":""}')),
  );
});

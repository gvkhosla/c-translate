import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FetchHttpClient, FileSystem, HttpClient } from '@effect/platform';
import { NodeFileSystem } from '@effect/platform-node';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Cause, Deferred, Effect, Exit, Fiber, Layer, Scope } from 'effect';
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
                onEvent: () => Effect.void,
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

const fixture = 'fixture';
const modelSpec = {
  url: 'data:application/octet-stream,' + fixture,
  name: 'model.bin',
  bytes: fixture.length,
  sha256: createHash('sha256').update(fixture).digest('hex'),
};
const runModelTest = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    Scope.Scope | FileSystem.FileSystem | HttpClient.HttpClient
  >,
) =>
  Effect.runPromise(
    Effect.scoped(effect).pipe(
      Effect.provide(Layer.merge(NodeFileSystem.layer, FetchHttpClient.layer)),
    ),
  );

test('verified download installs a private file and resets progress', () =>
  runModelTest(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      const progress: number[] = [];
      const path = yield* downloadModel(
        dir,
        (v) => progress.push(v),
        modelSpec,
      );
      assert.equal(path, join(dir, modelSpec.name));
      assert.equal(yield* fs.readFileString(path), fixture);
      assert.equal((yield* fs.stat(path)).mode & 0o777, 0o600);
      assert.deepEqual(yield* fs.readDirectory(dir), [modelSpec.name]);
      assert.equal(progress.at(-2), 1);
      assert.equal(progress.at(-1), -1);
    }),
  ));

for (const [label, spec, message] of [
  ['wrong digest', { ...modelSpec, sha256: 'bad' }, /verification failed/i],
  [
    'short body',
    { ...modelSpec, bytes: fixture.length + 1 },
    /verification failed/i,
  ],
  [
    'oversized body',
    { ...modelSpec, bytes: fixture.length - 1 },
    /unexpected model size/i,
  ],
] as const) {
  test(`${label} preserves installed model and cleans partial`, () =>
    runModelTest(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped();
        const path = join(dir, spec.name);
        yield* fs.writeFileString(path, 'previous');
        const progress: number[] = [];
        const error = yield* Effect.flip(
          downloadModel(dir, (v) => progress.push(v), spec),
        );
        assert.equal(error._tag, 'StudioError');
        assert.equal(error.operation, 'model');
        assert.match(error.message, message);
        assert.equal(progress.at(-1), -1);
        assert(progress.every((n) => n <= 1));
        assert.equal(yield* fs.readFileString(path), 'previous');
        assert.deepEqual(yield* fs.readDirectory(dir), [spec.name]);
      }),
    ));
}

test('a rejected HTTP status is not installed even with a matching body', () =>
  runModelTest(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      const progress: number[] = [];
      const error = yield* downloadModel(
        dir,
        (v) => progress.push(v),
        modelSpec,
      ).pipe(
        Effect.provideService(
          FetchHttpClient.Fetch,
          async () => new Response(fixture, { status: 404 }),
        ),
        Effect.flip,
      );
      assert.match(error.message, /model download failed/i);
      assert.deepEqual(progress, [-1]);
      assert.deepEqual(yield* fs.readDirectory(dir), []);
    }),
  ));

test(
  'interrupting a stalled download cancels the body and removes only staging',
  { timeout: 3000 },
  () =>
    runModelTest(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped();
        const path = join(dir, modelSpec.name);
        yield* fs.writeFileString(path, 'previous');
        const waiting = yield* Deferred.make<void>();
        let sent = false,
          cancelled = false;
        const body = new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              if (sent) {
                Effect.runSync(Deferred.succeed(waiting, undefined));
              } else {
                sent = true;
                controller.enqueue(new TextEncoder().encode('fix'));
              }
            },
            cancel() {
              cancelled = true;
            },
          },
          { highWaterMark: 0 },
        );
        const progress: number[] = [];
        const fiber = yield* downloadModel(
          dir,
          (v) => progress.push(v),
          modelSpec,
        ).pipe(
          Effect.provideService(
            FetchHttpClient.Fetch,
            async () => new Response(body),
          ),
          Effect.forkScoped,
        );
        yield* Deferred.await(waiting);
        const partial = (yield* fs.readDirectory(dir, {
          recursive: true,
        })).find((p) => p.endsWith('.part'));
        assert(partial);
        assert.equal(yield* fs.readFileString(join(dir, partial)), 'fix');
        assert.equal(yield* fs.readFileString(path), 'previous');
        const exit = yield* Fiber.interrupt(fiber);
        assert(Exit.isFailure(exit) && Cause.isInterruptedOnly(exit.cause));
        assert(cancelled);
        assert.deepEqual(progress, [3 / modelSpec.bytes, -1]);
        assert.deepEqual(yield* fs.readDirectory(dir), [modelSpec.name]);
        assert.equal(yield* fs.readFileString(path), 'previous');
      }),
    ),
);
test('sketch schema accepts no-change and rejects malformed provider data', async () => {
  assert.equal(await Effect.runPromise(parseSketch('null')), null);
  await assert.rejects(
    Effect.runPromise(parseSketch('{"read":"guess","steps":[],"check":""}')),
  );
});

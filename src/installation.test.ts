import { FileSystem } from '@effect/platform';
import { NodeContext } from '@effect/platform-node';
import { Effect } from 'effect';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { findProvider, firstModel } from './installation.js';

test('firstModel skips missing paths and directories and follows model symlinks', () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped();
        const model = join(dir, 'model.bin');
        const link = join(dir, 'chosen.bin');
        yield* fs.writeFileString(model, 'model');
        yield* fs.symlink(model, link);
        assert.equal(
          yield* firstModel([
            undefined,
            dir,
            join(dir, 'missing'),
            link,
            model,
          ]),
          link,
        );
        assert.equal(yield* firstModel([dir]), '');
      }),
    ).pipe(Effect.provide(NodeContext.layer)),
  ));

test('findProvider requires executable access and respects provider preference', async () => {
  const { PATH, MEETING_SKETCH_PROVIDER } = process.env;
  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped({
            prefix: 'path with spaces-',
          });
          process.env.PATH = dir;
          delete process.env.MEETING_SKETCH_PROVIDER;
          yield* fs.writeFileString(join(dir, 'codex'), '', { mode: 0o600 });
          yield* fs.writeFileString(join(dir, 'claude'), '', { mode: 0o700 });
          assert.equal(yield* findProvider, 'claude');
          yield* fs.chmod(join(dir, 'codex'), 0o700);
          assert.equal(yield* findProvider, 'codex');
          process.env.MEETING_SKETCH_PROVIDER = 'claude';
          assert.equal(yield* findProvider, 'claude');
          process.env.MEETING_SKETCH_PROVIDER = 'off';
          assert.equal(yield* findProvider, null);
        }),
      ).pipe(Effect.provide(NodeContext.layer)),
    );
  } finally {
    if (PATH === undefined) delete process.env.PATH;
    else process.env.PATH = PATH;
    if (MEETING_SKETCH_PROVIDER === undefined)
      delete process.env.MEETING_SKETCH_PROVIDER;
    else process.env.MEETING_SKETCH_PROVIDER = MEETING_SKETCH_PROVIDER;
  }
});

import { FileSystem } from '@effect/platform/FileSystem';
import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { Effect } from 'effect';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { makeStudioSettings } from './studio-settings.js';

test('studio settings resolve live model candidates and persist a choice for the next launch', () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped();
        const binary = join(dir, 'worker'),
          preference = join(dir, 'model-path.txt');
        const fallback = join(dir, 'fallback.bin'),
          picked = join(dir, 'picked.bin');
        const load = makeStudioSettings(
          [binary, join(dir, 'addon')],
          preference,
          () => [fallback],
          'claude',
        );
        const settings = yield* load;
        assert.deepEqual(yield* settings.config, {
          provider: 'claude',
          model: '',
          ready: false,
          problem: 'Build the speech engine with npm run native and npm run build.',
        });
        yield* fs.writeFileString(binary, '');
        assert.equal((yield* settings.config).ready, false);
        yield* fs.writeFileString(join(dir, 'addon'), '');
        assert.equal(
          (yield* settings.config).problem,
          'Choose a Whisper model to start recording.',
        );
        yield* fs.writeFileString(fallback, '');
        assert.equal(yield* settings.modelPath, fallback);
        yield* fs.writeFileString(picked, '');
        yield* settings.remember(picked);
        assert.equal(yield* fs.readFileString(preference), picked);
        assert.equal((yield* fs.stat(preference)).mode & 0o777, 0o600);
        assert.deepEqual(yield* settings.config, {
          provider: 'claude',
          model: 'picked.bin',
          ready: true,
          problem: '',
        });
        yield* fs.writeFileString(preference, `${picked}\n`);
        assert.equal(yield* (yield* load).modelPath, picked);
        yield* fs.remove(picked);
        assert.equal(yield* settings.modelPath, fallback);
      }),
    ).pipe(Effect.provide(NodeFileSystem.layer)),
  ));

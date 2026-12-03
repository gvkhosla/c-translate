import * as FileSystem from '@effect/platform/FileSystem';
import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { Effect } from 'effect';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { bundle } from './bundle.js';

test('a Node platform bundle ships its adapters and transitive shared license', () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const tmp = yield* fs.makeTempDirectoryScoped();
        const notices = join(tmp, 'licenses');
        yield* bundle(
          {
            stdin: {
              contents: `import { layer } from '@effect/platform-node/NodeContext'; console.log(layer);`,
              resolveDir: process.cwd(),
            },
            platform: 'node',
            outfile: join(tmp, 'out.cjs'),
          },
          notices,
        );
        for (const name of [
          '@effect/platform',
          '@effect/platform-node',
          '@effect/platform-node-shared',
        ]) {
          assert.equal(
            yield* fs.readFileString(
              join(notices, `LICENSE-${name.replace('/', '-')}.txt`),
            ),
            yield* fs.readFileString(join('node_modules', name, 'LICENSE')),
          );
        }
      }),
    ).pipe(Effect.provide(NodeFileSystem.layer)),
  ));

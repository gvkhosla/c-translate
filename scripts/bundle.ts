import * as FileSystem from '@effect/platform/FileSystem';
import { Effect } from 'effect';
import { build, type BuildOptions } from 'esbuild';
import { join } from 'node:path';

// Ship the licenses with each independently distributed bundle, including
// dependencies contributed by Platform adapters in the Electron main process.
export const bundle = (options: BuildOptions, notices: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const { metafile } = yield* Effect.tryPromise(() =>
      build({
        ...options,
        bundle: true,
        legalComments: 'eof',
        metafile: true,
      }),
    );
    const packages = new Map<string, string>(
      ['effect', 'fast-check', 'pure-rand', '@standard-schema/spec'].map(
        (name) => [name, `node_modules/${name}`] as const,
      ),
    );
    for (const output of Object.values(metafile.outputs)) {
      for (const [file, { bytesInOutput }] of Object.entries(output.inputs)) {
        const match = /^(.*\bnode_modules\/)((?:@[^/]+\/)?[^/]+)\//.exec(file);
        if (bytesInOutput && match) packages.set(match[2], match[1] + match[2]);
      }
    }
    yield* fs.makeDirectory(notices, { recursive: true });
    for (const [name, directory] of packages) {
      const files = yield* fs.readDirectory(directory);
      const license = files.find((file) =>
        /^licen[sc]e(?:\.(?:txt|md))?$/i.test(file),
      );
      if (!license)
        return yield* Effect.fail(
          new Error(`Missing bundled license for ${name}`),
        );
      yield* fs.copyFile(
        join(directory, license),
        join(notices, `LICENSE-${name.replace('/', '-')}.txt`),
      );
    }
  });

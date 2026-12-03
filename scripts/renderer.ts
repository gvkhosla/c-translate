import * as FileSystem from '@effect/platform/FileSystem';
import { Effect } from 'effect';
import { bundle } from './bundle.js';
import { runMain } from './cli.js';

runMain(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const outdir = 'build/desktop';
    yield* fs.copy('desktop', outdir, { overwrite: true });
    yield* fs.copyFile('LICENSE', `${outdir}/LICENSE`);
    yield* bundle(
      {
        entryPoints: {
          app: 'src/renderer/ui.ts',
          capture: 'src/renderer/capture.worklet.ts',
        },
        outdir,
        platform: 'browser',
        format: 'iife',
        target: 'es2022',
        minify: true,
      },
      outdir,
    );
  }),
);

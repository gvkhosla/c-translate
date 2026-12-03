import { bundle } from './bundle.js';
import { runMain } from './cli.js';

runMain(
  bundle(
    {
      entryPoints: ['src/main.ts', 'src/preload.ts', 'src/native-worker.ts'],
      outdir: 'build',
      outExtension: { '.js': '.cjs' },
      format: 'cjs',
      platform: 'node',
      target: 'node22',
      external: ['electron'],
      logLevel: 'info',
    },
    'build/licenses',
  ),
);

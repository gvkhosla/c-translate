import './renderer.mjs';
import { build } from 'esbuild';
await build({
  entryPoints: ['src/main.ts', 'src/preload.ts'],
  outdir: 'build',
  outExtension: { '.js': '.cjs' },
  bundle: true,
  format: 'cjs',
  platform: 'node',
  target: 'node22',
  external: ['electron'],
  logLevel: 'info',
  legalComments: 'eof',
});

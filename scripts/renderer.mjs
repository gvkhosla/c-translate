import { build } from 'esbuild';
import { cp, mkdir } from 'node:fs/promises';
await mkdir('build/desktop', { recursive: true });
await cp('desktop', 'build/desktop', { recursive: true });
// The independently published web demo distributes the same bundled libraries.
for (const name of [
  'effect',
  'fast-check',
  'pure-rand',
  '@standard-schema/spec',
]) {
  await cp(
    `node_modules/${name}/LICENSE`,
    `build/desktop/LICENSE-${name.replace('/', '-')}.txt`,
  );
}
await build({
  entryPoints: {
    app: 'src/renderer/ui.ts',
    capture: 'src/renderer/capture.worklet.ts',
  },
  outdir: 'build/desktop',
  platform: 'browser',
  format: 'iife',
  target: 'es2022',
  bundle: true,
  minify: true,
  legalComments: 'eof',
});

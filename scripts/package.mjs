import { packager } from '@electron/packager';
import { mkdir, cp, rm, writeFile, readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
const stage = resolve('build/stage');
await rm(stage, { recursive: true, force: true });
await mkdir(join(stage, 'build'), { recursive: true });
for (const f of ['main.cjs', 'preload.cjs'])
  await cp('build/' + f, join(stage, 'build', f));
await cp('build/desktop', join(stage, 'desktop'), { recursive: true });
await cp('LICENSE', join(stage, 'LICENSE'));
for (const pkg of ['effect', 'fast-check', 'pure-rand'])
  await cp(`node_modules/${pkg}/LICENSE`, join(stage, `LICENSE-${pkg}`));
await cp(
  'node_modules/@standard-schema/spec/LICENSE',
  join(stage, 'LICENSE-standard-schema'),
);
await cp('.native/build/whisper-LICENSE', join(stage, 'LICENSE-whisper.cpp'));
const { version, devDependencies } = JSON.parse(
  await readFile('package.json', 'utf8'),
);
await writeFile(
  join(stage, 'package.json'),
  JSON.stringify({
    name: 'meeting-sketch',
    productName: 'Meeting Sketch',
    version,
    main: 'build/main.cjs',
    license: 'MIT',
  }),
);
const paths = await packager({
  dir: stage,
  out: resolve('release'),
  name: 'Meeting Sketch',
  icon: resolve('artwork/icon.icns'),
  osxSign: {
    identity: '-',
    identityValidation: false,
    preAutoEntitlements: false,
    continueOnError: false,
    // Ad-hoc builds have no Developer ID team to validate embedded frameworks against.
    optionsForFile: () => ({ timestamp: 'none', hardenedRuntime: false }),
  },
  appBundleId: 'dev.khosla.meetingsketch',
  overwrite: true,
  prune: false,
  asar: true,
  electronVersion: devDependencies.electron,
  extraResource: [resolve('.native/build/out/meeting-asr')],
  extendInfo: {
    LSMinimumSystemVersion: '14.0',
    NSMicrophoneUsageDescription:
      'Transcribe your meeting with Whisper on this Mac.',
  },
});
console.log(paths.join('\n'));

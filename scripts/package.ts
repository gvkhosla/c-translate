import * as FileSystem from '@effect/platform/FileSystem';
import { packager } from '@electron/packager';
import { Console, Effect, Schema } from 'effect';
import { join, resolve } from 'node:path';
import { runMain } from './cli.js';

const manifest = Schema.parseJson(
  Schema.Struct({
    version: Schema.String,
    devDependencies: Schema.Struct({ electron: Schema.String }),
  }),
);

runMain(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const { version, devDependencies } = yield* fs
      .readFileString('package.json')
      .pipe(Effect.flatMap(Schema.decodeUnknown(manifest)));
    const stage = yield* fs.makeTempDirectoryScoped({
      directory: resolve('build'),
      prefix: 'stage-',
    });
    yield* fs.makeDirectory(join(stage, 'build'));
    for (const file of ['main.cjs', 'preload.cjs'])
      yield* fs.copyFile(join('build', file), join(stage, 'build', file));
    yield* fs.copy('build/desktop', join(stage, 'desktop'));
    yield* fs.copy('build/licenses', stage);
    yield* fs.copyFile('LICENSE', join(stage, 'LICENSE'));
    yield* fs.copy('.native/build-binding/licenses', stage);
    yield* fs.writeFileString(
      join(stage, 'package.json'),
      JSON.stringify({
        name: 'meeting-sketch',
        productName: 'Meeting Sketch',
        version,
        main: 'build/main.cjs',
        license: 'MIT',
      }),
    );
    const paths = yield* Effect.tryPromise(() =>
      packager({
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
        extraResource: [
          resolve('build/native-worker.cjs'),
          resolve('.native/build-binding/out/whisper.node'),
        ],
        extendInfo: {
          LSMinimumSystemVersion: '14.0',
          NSMicrophoneUsageDescription:
            'Transcribe your meeting with Whisper on this Mac.',
        },
      }),
    );
    yield* Console.log(paths.join('\n'));
  }),
);

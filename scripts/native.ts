import * as Command from '@effect/platform/Command';
import * as FileSystem from '@effect/platform/FileSystem';
import { Effect } from 'effect';
import { resolve } from 'node:path';
import { runCommand, runMain } from './cli.js';

runMain(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const archive = resolve('.native/whisper-v1.9.6.tar.gz');
    const cached = yield* fs.exists(archive);
    yield* runCommand(
      Command.make(
        'cmake',
        '-S',
        'native',
        '-B',
        '.native/build',
        '-DCMAKE_BUILD_TYPE=Release',
        ...(process.platform === 'darwin'
          ? ['-DCMAKE_OSX_DEPLOYMENT_TARGET=14.0']
          : []),
        ...(cached ? [`-DWHISPER_URL=${archive}`] : []),
      ),
    );
    yield* runCommand(
      Command.make(
        'cmake',
        '--build',
        '.native/build',
        '--target',
        'meeting-asr',
        '--config',
        'Release',
        '--parallel',
        '6',
      ),
    );
  }),
);

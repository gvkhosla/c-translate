import * as Command from '@effect/platform/Command';
import { Console, Effect } from 'effect';
import { runCommand, runMain } from './cli.js';

runMain(
  Effect.gen(function* () {
    if (process.platform !== 'darwin' || process.arch !== 'arm64')
      return yield* Effect.fail(
        new Error('Build the speech addon on an Apple Silicon Mac.'),
      );
    const dir = '.native/build-binding';
    yield* runCommand(
      Command.make(
        'cmake',
        '-S',
        'native',
        '-B',
        dir,
        '-DCMAKE_BUILD_TYPE=Release',
        '-DCMAKE_OSX_ARCHITECTURES=arm64',
        '-DCMAKE_OSX_DEPLOYMENT_TARGET=14.0',
      ),
    );
    yield* runCommand(
      Command.make(
        'cmake',
        '--build',
        dir,
        '--target',
        'whisper-addon',
        '--config',
        'Release',
        '--parallel',
        '6',
      ),
    );
    const info = yield* Command.string(
      Command.make(
        'xcrun',
        'vtool',
        '-arch',
        'arm64',
        '-show-build',
        `${dir}/out/whisper.node`,
      ),
    );
    if (!/^\s*platform MACOS$/m.test(info) || !/^\s*minos 14\.0$/m.test(info))
      return yield* Effect.fail(
        new Error(`Unexpected addon deployment target:\n${info}`),
      );
    yield* Console.log(info);
  }),
);

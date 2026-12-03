import { FileSystem } from '@effect/platform/FileSystem';
import { Effect, Ref } from 'effect';
import { basename } from 'node:path';
import type { StudioConfig } from './bridge.js';
import { firstModel } from './installation.js';
import type { Provider } from './sketch.js';

export const makeStudioSettings = (
  engineFiles: readonly string[],
  preference: string,
  fallbackModels: () => ReadonlyArray<string | undefined>,
  provider: Provider | null,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem;
    const saved = yield* fs.readFileString(preference).pipe(
      Effect.map((s) => s.trim()),
      Effect.orElseSucceed(() => ''),
    );
    const picked = yield* Ref.make(saved);
    const modelPath = Ref.get(picked).pipe(
      Effect.flatMap((path) => firstModel([path, ...fallbackModels()])),
      Effect.provideService(FileSystem, fs),
    );
    const config = Effect.gen(function* () {
      const path = yield* modelPath;
      const problem = !(yield* Effect.every(engineFiles, (file) => fs.exists(file)))
        ? 'Build the speech engine with npm run native and npm run build.'
        : !path
          ? 'Choose a Whisper model to start recording.'
          : '';
      return {
        model: path ? basename(path) : '',
        provider,
        ready: !problem,
        problem,
      } satisfies StudioConfig;
    });
    const remember = (path: string) =>
      fs
        .writeFileString(preference, path, {
          mode: 0o600,
        })
        .pipe(Effect.zipRight(Ref.set(picked, path)));
    return { provider, modelPath, config, remember };
  });
export type StudioSettings = Effect.Effect.Success<
  ReturnType<typeof makeStudioSettings>
>;

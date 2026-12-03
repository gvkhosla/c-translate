import { Command, FileSystem } from '@effect/platform';
import { Effect } from 'effect';
import { delimiter, join } from 'node:path';
import type { Provider } from './sketch.js';
export const firstModel = (paths: ReadonlyArray<string | undefined>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    for (const path of paths) {
      if (
        path &&
        (yield* fs.stat(path).pipe(
          Effect.map((s) => s.type === 'File'),
          Effect.orElseSucceed(() => false),
        ))
      )
        return path;
    }
    return '';
  });
export const findProvider = Effect.gen(function* () {
  const pref = process.env.MEETING_SKETCH_PROVIDER;
  if (pref === 'off') return null;
  const fs = yield* FileSystem.FileSystem;
  const candidates: Provider[] =
    pref === 'claude'
      ? ['claude']
      : pref === 'codex'
        ? ['codex']
        : ['codex', 'claude'];
  for (const name of candidates)
    for (const dir of (process.env.PATH ?? '').split(delimiter)) {
      const path = join(dir, name);
      if (!(yield* fs.exists(path).pipe(Effect.orElseSucceed(() => false))))
        continue;
      // FileSystem.access has no X_OK option. Let the OS check effective access.
      if (
        yield* Command.exitCode(Command.make('/bin/test', '-x', path)).pipe(
          Effect.map((code) => code === 0),
          Effect.orElseSucceed(() => false),
        )
      )
        return name;
    }
  return null;
});

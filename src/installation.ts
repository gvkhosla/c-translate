import { Effect } from 'effect';
import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { io } from './domain.js';
import type { Provider } from './sketch.js';
export const firstModel = (paths: ReadonlyArray<string | undefined>) =>
  Effect.gen(function* () {
    for (const path of paths) {
      if (
        path &&
        (yield* io('model', () => stat(path)).pipe(
          Effect.map((s) => s.isFile()),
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
  const candidates: Provider[] =
    pref === 'claude'
      ? ['claude']
      : pref === 'codex'
        ? ['codex']
        : ['codex', 'claude'];
  for (const name of candidates)
    for (const dir of (process.env.PATH ?? '').split(delimiter)) {
      if (
        yield* io('provider', () =>
          access(join(dir, name), constants.X_OK),
        ).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        )
      )
        return name;
    }
  return null;
});

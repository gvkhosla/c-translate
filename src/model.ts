import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Effect } from 'effect';
import { io, failure } from './domain.js';
export const defaultModel = 'ggml-large-v3-turbo-q5_0.bin';
const turbo = {
  name: defaultModel,
  url:
    'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/' + defaultModel,
  bytes: 574041195,
  sha256: '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2',
};

/** A .part file is never published before both length and digest match. */
export const downloadModel = (
  dir: string,
  progress: (n: number) => void,
  spec = turbo,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      yield* io('model', () => mkdir(dir, { recursive: true }));
      const dest = join(dir, spec.name);
      const tmp = yield* Effect.acquireRelease(
        Effect.sync(() => dest + '.' + randomUUID() + '.part'),
        (path) =>
          Effect.promise(() => rm(path, { force: true })).pipe(
            Effect.ensuring(Effect.sync(() => progress(-1))),
          ),
      );
      const verified = yield* io('model', async (signal) => {
        const r = await fetch(spec.url, { signal });
        if (!r.ok || !r.body)
          throw Error(
            'Model download failed. Check your connection or choose a model file.',
          );
        let n = 0;
        const digest = createHash('sha256');
        const meter = new Transform({
          transform(chunk, _, cb) {
            n += chunk.length;
            if (n > spec.bytes) return cb(Error('Unexpected model size.'));
            digest.update(chunk);
            progress(n / spec.bytes);
            cb(null, chunk);
          },
        });
        await pipeline(
          Readable.from(r.body as unknown as AsyncIterable<Uint8Array>),
          meter,
          createWriteStream(tmp, { flags: 'wx', mode: 0o600 }),
          { signal },
        );
        return n === spec.bytes && digest.digest('hex') === spec.sha256;
      });
      if (!verified)
        return yield* Effect.fail(
          failure('model', 'Model verification failed. Nothing was installed.'),
        );
      yield* io('model', () => rename(tmp, dest));
      return dest;
    }),
  );

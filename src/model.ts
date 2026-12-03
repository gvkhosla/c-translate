import { FileSystem, HttpClient } from '@effect/platform';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { Effect, Stream } from 'effect';
import { failure } from './domain.js';
export const defaultModel = 'ggml-large-v3-turbo-q5_0.bin';
const turbo = {
  name: defaultModel,
  url:
    'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/' + defaultModel,
  bytes: 574041195,
  sha256: '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2',
};
const downloadFailed =
  'Model download failed. Check your connection or choose a model file.';

/** A .part file is never published before both length and digest match. */
export const downloadModel = (
  dir: string,
  progress: (n: number) => void,
  spec = turbo,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const client = HttpClient.withScope(yield* HttpClient.HttpClient);
      yield* fs.makeDirectory(dir, { recursive: true });
      const staging = yield* fs.makeTempDirectoryScoped({
        directory: dir,
        prefix: '.model-download-',
      });
      const tmp = join(staging, 'model.part');
      const response = yield* client.get(spec.url);
      if (response.status < 200 || response.status >= 300)
        return yield* Effect.fail(new Error(downloadFailed));

      let bytes = 0;
      const digest = createHash('sha256');
      yield* response.stream.pipe(
        Stream.mapError((e) =>
          e.reason === 'EmptyBody' ? new Error(downloadFailed) : e,
        ),
        Stream.tap((chunk) => {
          bytes += chunk.byteLength;
          if (bytes > spec.bytes)
            return Effect.fail(new Error('Unexpected model size.'));
          digest.update(chunk);
          return Effect.sync(() => progress(bytes / spec.bytes));
        }),
        Stream.run(fs.sink(tmp, { flag: 'wx', mode: 0o600 })),
      );
      if (bytes !== spec.bytes || digest.digest('hex') !== spec.sha256)
        return yield* Effect.fail(
          new Error('Model verification failed. Nothing was installed.'),
        );
      const dest = join(dir, spec.name);
      yield* Effect.uninterruptible(fs.rename(tmp, dest));
      return dest;
    }),
  ).pipe(
    Effect.mapError((e) => failure('model', e.message)),
    Effect.ensuring(Effect.sync(() => progress(-1))),
  );

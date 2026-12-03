import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
export const defaultModel = 'ggml-large-v3-turbo-q5_0.bin';
const bytes = 574041195,
  hash = '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2';
export async function downloadModel(
  dir: string,
  progress: (fraction: number) => void,
  signal: AbortSignal,
) {
  await mkdir(dir, { recursive: true });
  const dest = join(dir, defaultModel),
    tmp = dest + '.' + randomUUID() + '.part';
  try {
    const r = await fetch(
      'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/' +
        defaultModel,
      { signal },
    );
    if (!r.ok || !r.body)
      throw Error(
        'Model download failed. Check your connection or choose a model file.',
      );
    let n = 0;
    const digest = createHash('sha256');
    const meter = new Transform({
      transform(chunk, _, cb) {
        n += chunk.length;
        if (n > bytes) return cb(Error('Unexpected model size.'));
        digest.update(chunk);
        progress(n / bytes);
        cb(null, chunk);
      },
    });
    await pipeline(
      Readable.from(r.body as unknown as AsyncIterable<Uint8Array>),
      meter,
      createWriteStream(tmp, { flags: 'wx', mode: 0o600 }),
      { signal },
    );
    if (n !== bytes || digest.digest('hex') !== hash)
      throw Error('Model verification failed. Nothing was installed.');
    await rename(tmp, dest);
    return dest;
  } finally {
    await rm(tmp, { force: true });
    progress(-1);
  }
}

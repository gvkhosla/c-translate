import { spawn } from 'node:child_process';
import { Effect } from 'effect';
import { failure, io } from './domain.js';

/** Own the child *before* waiting for its ready frame, so cancelling warmup cannot orphan it. */
export const openWhisper = (binary: string, model: string) =>
  Effect.gen(function* () {
    const proc = yield* Effect.acquireRelease(
      Effect.try({
        try: () =>
          spawn(binary, [model], { stdio: ['pipe', 'pipe', 'ignore'] }),
        catch: () => failure('whisper', 'Cannot launch local Whisper worker.'),
      }),
      (p) =>
        Effect.sync(() => {
          p.kill('SIGKILL');
        }),
    );
    let fault: Error | undefined;
    proc.on('error', (e) => {
      fault = e;
    });
    proc.stdin.on('error', (e) => {
      fault = e;
    });
    const chunks = proc.stdout[Symbol.asyncIterator]();
    let bytes: Buffer = Buffer.alloc(0);
    const frame = io('whisper', async () => {
      while (true) {
        if (fault) throw fault;
        if (bytes.length >= 4) {
          const length = bytes.readUInt32LE();
          if (length > 1024 * 1024) throw Error('Invalid Whisper response.');
          if (bytes.length >= length + 4) {
            const text = bytes.toString('utf8', 4, length + 4).trim();
            bytes = bytes.subarray(length + 4);
            return text;
          }
        }
        const next = await chunks.next();
        if (next.done) throw Error('Local transcriber stopped.');
        bytes = Buffer.concat([bytes, next.value]);
      }
    }).pipe(
      Effect.timeoutFail({
        duration: '2 minutes',
        onTimeout: () => failure('whisper', 'Whisper timed out.'),
      }),
      Effect.onError(() =>
        Effect.sync(() => {
          proc.kill('SIGKILL');
        }),
      ),
    );
    const ready = yield* frame.pipe(
      Effect.mapError(() =>
        failure(
          'whisper',
          'Whisper could not load this model. Choose a whisper.cpp GGML model and try again.',
        ),
      ),
    );
    if (ready !== 'ready')
      return yield* Effect.fail(
        failure('whisper', 'Unexpected Whisper response.'),
      );
    return {
      decode: (pcm: Int16Array) =>
        Effect.gen(function* () {
          if (!pcm.length || pcm.length > 320000)
            return yield* Effect.fail(
              failure('whisper', 'Invalid segment length.'),
            );
          if (proc.killed || proc.exitCode !== null)
            return yield* Effect.fail(
              failure('whisper', 'Worker is no longer available.'),
            );
          const header = Buffer.alloc(4);
          header.writeUInt32LE(pcm.byteLength);
          proc.stdin.write(header);
          proc.stdin.write(
            Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength),
          );
          return yield* frame;
        }),
    };
  });

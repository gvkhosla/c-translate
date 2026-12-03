import { Command, type CommandExecutor } from '@effect/platform';
import { Chunk, Effect, Option, Queue, Stream } from 'effect';
import { join } from 'node:path';
import { failure } from './domain.js';

// A packaged Node-mode Electron child cannot use app.asar as its entry point.
export const whisperFiles = (root: string, resources?: string) => ({
  worker: join(resources ?? join(root, 'build'), 'native-worker.cjs'),
  addon: join(
    resources ?? join(root, '.native/build-binding/out'),
    'whisper.node',
  ),
});

export const whisperCommand = (
  executable: string,
  files: ReturnType<typeof whisperFiles>,
  model: string,
) =>
  Command.make(executable, files.worker, model, files.addon).pipe(
    Command.env({ ELECTRON_RUN_AS_NODE: '1' }),
  );

const killWorker = (proc: CommandExecutor.Process) =>
  proc.kill('SIGKILL').pipe(Effect.whenEffect(proc.isRunning), Effect.ignore);

/** Own the child before waiting for its ready frame, so cancelling warmup cannot orphan it. */
export const openWhisper = (command: Command.Command) =>
  Effect.gen(function* () {
    const proc = yield* Effect.acquireRelease(
      Command.start(command).pipe(
        Effect.mapError(() =>
          failure('whisper', 'Cannot launch local Whisper worker.'),
        ),
      ),
      killWorker,
    );
    yield* Effect.forkScoped(Stream.runDrain(proc.stderr));
    // Running stdin's sink to completion closes the pipe. Keep one writer for the model's lifetime.
    const input = yield* Queue.bounded<Uint8Array>(1);
    yield* Effect.forkScoped(
      Stream.run(Stream.fromQueue(input), proc.stdin).pipe(
        Effect.catchAll(() => killWorker(proc)),
      ),
    );
    const pull = yield* Stream.toPull(Stream.rechunk(proc.stdout, 1));
    let remaining: Uint8Array = new Uint8Array();
    const readBytes = (size: number) =>
      Effect.gen(function* () {
        const bytes = Buffer.allocUnsafe(size);
        for (let offset = 0; offset < size; ) {
          if (!remaining.length) {
            const chunk = yield* pull.pipe(
              Effect.mapError((end) =>
                failure(
                  'whisper',
                  Option.isSome(end)
                    ? end.value.message
                    : 'Local transcriber stopped.',
                ),
              ),
            );
            remaining = Chunk.unsafeHead(chunk); // rechunk(1) emits exactly one buffer
          }
          const n = Math.min(remaining.length, size - offset);
          bytes.set(remaining.subarray(0, n), offset);
          remaining = remaining.subarray(n);
          offset += n;
        }
        return bytes;
      });
    const exchange = (send: Effect.Effect<unknown>) =>
      Effect.gen(function* () {
        yield* send;
        const length = (yield* readBytes(4)).readUInt32LE();
        if (length > 1024 * 1024)
          return yield* Effect.fail(
            failure('whisper', 'Invalid Whisper response.'),
          );
        return (yield* readBytes(length)).toString('utf8').trim();
      }).pipe(
        Effect.timeoutFail({
          duration: '2 minutes',
          onTimeout: () => failure('whisper', 'Whisper timed out.'),
        }),
        Effect.onError(() => killWorker(proc)),
      );
    const ready = yield* exchange(Effect.void).pipe(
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
    const serial = yield* Effect.makeSemaphore(1);
    return {
      decode: (pcm: Int16Array) =>
        serial.withPermits(1)(
          Effect.gen(function* () {
            if (!pcm.length || pcm.length > 320000)
              return yield* Effect.fail(
                failure('whisper', 'Invalid segment length.'),
              );
            if (
              !(yield* proc.isRunning.pipe(
                Effect.mapError((e) => failure('whisper', e.message)),
              ))
            )
              return yield* Effect.fail(
                failure('whisper', 'Worker is no longer available.'),
              );
            const packet = Buffer.allocUnsafe(4 + pcm.byteLength);
            packet.writeUInt32LE(pcm.byteLength);
            packet.set(
              new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength),
              4,
            );
            return yield* exchange(Queue.offer(input, packet));
          }),
        ),
    };
  });

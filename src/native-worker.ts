import * as NodeRuntime from '@effect/platform-node/NodeRuntime';
import * as NodeSink from '@effect/platform-node/NodeSink';
import * as NodeStream from '@effect/platform-node/NodeStream';
import { Effect, identity, Stream } from 'effect';
import { availableParallelism } from 'node:os';
import { isAbsolute } from 'node:path';

// Native subset of @fugood/whisper.node 1.1.3's lib/binding.ts; load only the
// platform addon, never the JS wrapper (which also resolves other backends).
interface WhisperContext {
  transcribeData(
    pcm: ArrayBuffer,
    options: { language: string; maxThreads: number; maxContext: number },
  ): {
    stop(): Promise<void>;
    promise: Promise<{ result: string; isAborted: boolean }>;
  };
  release(): Promise<void>;
}
interface WhisperAddon {
  WhisperContext: new (options: {
    filePath: string;
    useGpu: boolean;
  }) => WhisperContext;
}

const pcmFrames = () => {
  const header = Buffer.alloc(4);
  let target: Uint8Array<ArrayBuffer> = header;
  let filled = 0;

  function* consume(chunk: Uint8Array) {
    for (let offset = 0; offset < chunk.length; ) {
      const take = Math.min(target.length - filled, chunk.length - offset);
      target.set(chunk.subarray(offset, offset + take), filled);
      offset += take;
      filled += take;
      if (filled !== target.length) continue;
      filled = 0;
      if (target === header) {
        const length = header.readUInt32LE();
        if (!length || length % 2 || length > 16000 * 2 * 20)
          throw Error('Invalid PCM frame length.');
        // transcribeData wants a whole, exact-size PCM16 ArrayBuffer, not float samples.
        target = new Uint8Array(length);
      } else {
        yield target.buffer;
        target = header;
      }
    }
  }

  return NodeStream.fromReadable(() => process.stdin, identity).pipe(
    Stream.flatMap((chunk) => Stream.fromIteratorSucceed(consume(chunk), 1)),
    Stream.concat(
      Stream.execute(
        Effect.sync(() => {
          if (filled || target !== header) throw Error('Truncated PCM frame.');
        }),
      ),
    ),
  );
};

const decode = (context: WhisperContext, pcm: ArrayBuffer) =>
  Effect.async<string, Error>((resume) => {
    const job = context.transcribeData(pcm, {
      language: 'en',
      maxThreads: Math.min(6, availableParallelism()),
      maxContext: 0,
    });
    job.promise.then(
      ({ result, isAborted }) =>
        resume(
          isAborted
            ? Effect.fail(Error('Decode aborted.'))
            : Effect.succeed(result),
        ),
      (error) => resume(Effect.fail(Error('Decode failed.', { cause: error }))),
    );
    return Effect.promise(() => job.stop());
  });

const frame = (text: string) => {
  const size = Buffer.byteLength(text);
  if (size > 1024 * 1024) throw Error('Oversized Whisper response.');
  const bytes = Buffer.allocUnsafe(4 + size);
  bytes.writeUInt32LE(size);
  bytes.write(text, 4);
  return bytes;
};

NodeRuntime.runMain(
  Effect.scoped(
    Effect.gen(function* () {
      const [, , model, addonPath] = process.argv;
      if (!model || !addonPath || !isAbsolute(addonPath))
        return yield* Effect.fail(
          Error('Expected model and absolute native addon path.'),
        );
      const context = yield* Effect.acquireRelease(
        Effect.try(() => {
          const { WhisperContext } = require(addonPath) as WhisperAddon;
          return new WhisperContext({ filePath: model, useGpu: true });
        }),
        (context) => Effect.promise(() => context.release()),
      );
      yield* Stream.succeed('ready').pipe(
        Stream.concat(
          pcmFrames().pipe(Stream.mapEffect((pcm) => decode(context, pcm))),
        ),
        Stream.map(frame),
        Stream.run(NodeSink.fromWritable(() => process.stdout, identity)),
      );
    }),
  ),
  { disableErrorReporting: true },
); // stdout is exclusively framed protocol data.

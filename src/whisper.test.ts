import * as NodeContext from '@effect/platform-node/NodeContext';
import { Command, FileSystem } from '@effect/platform';
import { Effect, Fiber, TestClock, TestContext } from 'effect';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { openWhisper } from './whisper.js';

// A real stdio peer: split a header, read the PCM slice and keep count in the same process.
const peer = `
const frame = text => {
  const data = Buffer.from(text);
  const header = Buffer.alloc(4);
  header.writeUInt32LE(data.length);
  return Buffer.concat([header, data]);
};
const ready = frame('ready');
process.stderr.write(Buffer.alloc(512000), () => {
  process.stdout.write(ready.subarray(0, 2));
  setTimeout(() => process.stdout.write(ready.subarray(2)), 10);
});
let bytes = Buffer.alloc(0), count = 0;
process.stdin.on('data', chunk => {
  bytes = Buffer.concat([bytes, chunk]);
  while (bytes.length >= 4) {
    const n = bytes.readUInt32LE();
    if (bytes.length < 4 + n) break;
    if (++count === 3) {
      process.stdout.write(Buffer.from([0xff, 0xff, 0xff, 0xff]));
    } else {
      process.stdout.write(frame(count + ':' + n + ':' + bytes.readInt16LE(4)));
    }
    bytes = bytes.subarray(4 + n);
  }
});`;

test(
  'Whisper keeps framed stdin open across decodes and kills a peer with an oversized reply',
  { timeout: 5000 },
  () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped();
          const script = join(dir, 'worker.cjs');
          yield* fs.writeFileString(script, peer);
          const worker = yield* openWhisper(
            Command.make(process.execPath, script),
          );
          const pcm = Int16Array.of(10, -20, 30).subarray(1);
          assert.match(
            (yield* Effect.flip(worker.decode(new Int16Array()))).message,
            /Invalid segment length/,
          );
          assert.equal(yield* worker.decode(pcm), '1:4:-20');
          assert.equal(yield* worker.decode(pcm), '2:4:-20');
          assert.match(
            (yield* Effect.flip(worker.decode(pcm))).message,
            /Invalid Whisper response/,
          );
          assert.match(
            (yield* Effect.flip(worker.decode(pcm))).message,
            /no longer available/,
          );
        }),
      ).pipe(Effect.provide(NodeContext.layer)),
    ),
);

test(
  'a stalled decode times out after two minutes and retires the worker',
  { timeout: 5000 },
  () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped();
          const script = join(dir, 'stalled.cjs');
          yield* fs.writeFileString(
            script,
            `
      process.stdout.write(Buffer.from([5, 0, 0, 0, ...Buffer.from('ready')]));
      process.stdin.resume();`,
          );
          const worker = yield* openWhisper(
            Command.make(process.execPath, script),
          );
          const pcm = Int16Array.of(5);
          const decode = yield* Effect.fork(worker.decode(pcm));
          yield* TestClock.adjust('2 minutes');
          assert.match(
            (yield* Effect.flip(Fiber.join(decode))).message,
            /Whisper timed out/,
          );
          assert.match(
            (yield* Effect.flip(worker.decode(pcm))).message,
            /no longer available/,
          );
        }),
      ).pipe(
        Effect.provide(NodeContext.layer),
        Effect.provide(TestContext.TestContext),
      ),
    ),
);

test(
  'interrupting Whisper warmup reaps even a worker that ignores SIGTERM',
  { timeout: 5000 },
  () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped();
          const script = join(dir, 'warming.cjs');
          const pidFile = join(dir, 'pid');
          yield* fs.writeFileString(
            script,
            `
      process.on('SIGTERM', () => {});
      require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
      setInterval(() => {}, 60000);`,
          );
          const warmup = yield* Effect.fork(
            Effect.scoped(openWhisper(Command.make(process.execPath, script))),
          );
          while (!(yield* fs.exists(pidFile))) yield* Effect.sleep('10 millis');
          const pid = Number(yield* fs.readFileString(pidFile));
          yield* Fiber.interrupt(warmup);
          assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
        }),
      ).pipe(Effect.provide(NodeContext.layer)),
    ),
);

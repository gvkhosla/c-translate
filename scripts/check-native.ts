// Decode the public JFK fixture that ships with the pinned whisper.cpp source.
import { FileSystem } from '@effect/platform/FileSystem';
import { Console, Effect } from 'effect';
import { runMain } from './cli.js';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { openWhisper, whisperCommand, whisperFiles } from '../src/whisper.js';
runMain(
  Effect.gen(function* () {
    const fs = yield* FileSystem;
    const wav = Buffer.from(
      yield* fs.readFile(
        '.native/build-binding/_deps/whisper_src-src/samples/jfk.wav',
      ),
    );
    let pcm: Int16Array | undefined;
    for (let i = 12; i + 8 <= wav.length; ) {
      const n = wav.readUInt32LE(i + 4);
      if (wav.toString('ascii', i, i + 4) === 'data') {
        const b = wav.subarray(i + 8, i + 8 + n);
        pcm = Int16Array.from({ length: b.length / 2 }, (_, j) =>
          b.readInt16LE(j * 2),
        );
        break;
      }
      i += 8 + n + (n % 2);
    }
    assert(pcm, 'missing PCM fixture');
    const samples = pcm;
    const worker = yield* openWhisper(
      whisperCommand(
        createRequire(import.meta.url)('electron') as string,
        whisperFiles(resolve('.')),
        resolve(
          process.argv[2] ||
            process.env.MEETING_MODEL ||
            'models/ggml-large-v3-turbo-q5_0.bin',
        ),
      ),
    );
    for (let pass = 0; pass < 2; pass++) {
      const text = yield* worker.decode(samples);
      assert.match(text, /country/i);
      yield* Console.log(`Decode ${pass + 1} (same model process): ${text}`);
    }
  }),
);

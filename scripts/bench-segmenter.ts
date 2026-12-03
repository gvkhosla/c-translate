// npx tsx scripts/bench-segmenter.ts
// Node CPU benchmark of the actual worklet callback; no device scheduling, IPC,
// or real-time waits. The mock port transfers the completed PCM to a local sink.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { Segment } from '../src/renderer/segmenter.js';

type Message = Segment | { done: true };
class MockProcessor {
  readonly messages: Message[] = [];
  readonly port = {
    onmessage: (_: { data: string }) => {},
    postMessage: (message: Message, transfer: ArrayBuffer[] = []) => {
      this.messages.push(structuredClone(message, { transfer }));
    },
  };
}
let Capture!: new () => MockProcessor & { process(input: Float32Array[][]): boolean };
Object.assign(globalThis, {
  AudioWorkletProcessor: MockProcessor,
  registerProcessor: (name: string, ctor: typeof Capture) => {
    assert.equal(name, 'local-capture');
    Capture = ctor;
  },
});
await import('../src/renderer/capture.worklet.js');

const quantum = 128;
function fixture(rate: number) {
  const blocks: Float32Array[][][] = [];
  let seed = 41;
  for (let offset = 0; offset < rate * 32; offset += quantum) {
    const samples = new Float32Array(quantum);
    for (let i = 0; i < quantum; i++) {
      const t = (offset + i) / rate;
      // Initial room tone, a sustained turn crossing the cap, pauses and short
      // turns, then a speaking tail which only the stop/flush path delivers.
      const voiced = (t >= 3 && t < 16) || (t >= 18 && t % 3 < 1.8) || t >= 31;
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      samples[i] = 0.002 * (seed / 2 ** 31 - 1) + (voiced
        ? 0.22 * (0.65 + 0.35 * Math.sin(2 * Math.PI * 4 * t)) * Math.sin(2 * Math.PI * 185 * t)
        : 0);
    }
    blocks.push([[samples]]);
  }
  return blocks;
}

for (const rate of [16_000, 48_000]) {
  Object.assign(globalThis, { sampleRate: rate });
  const blocks = fixture(rate);
  const times: number[] = [];
  let identity: string | undefined;
  let phrases = 0;
  for (let run = 0; run < 20; run++) {
    const processor = new Capture();
    const begin = performance.now();
    for (const block of blocks) processor.process(block);
    processor.port.onmessage({ data: 'flush' });
    const elapsed = performance.now() - begin;
    if (run >= 5) times.push(elapsed);
    assert.deepEqual(processor.messages.pop(), { done: true });
    const hash = createHash('sha256');
    phrases = processor.messages.length;
    assert(phrases > 0);
    for (const segment of processor.messages) {
      assert('pcm' in segment);
      hash.update(`${segment.start}:${segment.pcm.length}:`);
      hash.update(segment.pcm);
    }
    const digest = hash.digest('hex');
    identity ??= digest;
    assert.equal(digest, identity);
  }
  times.sort((a, b) => a - b);
  console.log(`${rate} Hz, 32 s, ${blocks.length} x ${quantum} frames, ${phrases} phrases, ` +
    `median ${times[7].toFixed(2)} ms, range ${times[0].toFixed(2)}–${times.at(-1)!.toFixed(2)} ms, sha256 ${identity}`);
}

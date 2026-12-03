import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Option } from 'effect';
import { makeSegmenter } from './renderer/segmenter.js';

test('silence stays bounded; speech retains pre-roll, timestamp and the last partial phrase', () => {
  const s = makeSegmenter(1000),
    silence = new Float32Array(100);
  for (let i = 0; i < 200; i++) assert(Option.isNone(s.push(silence)));
  s.push(Float32Array.of(2, -2, 0.5));
  const { start, pcm } = Option.getOrThrow(s.flush());
  assert.equal(start, 19.8);
  assert.equal(pcm.length, 203);
  assert.deepEqual([...pcm.slice(-3)], [32767, -32767, 16384]);
  assert(Option.isNone(s.flush()));
});
test('continuous speech emits at the cap; silence ends a later phrase without duplicating frames', () => {
  const s = makeSegmenter(1000),
    voice = new Float32Array(100).fill(0.25),
    silence = new Float32Array(100);
  for (let i = 0; i < 119; i++) assert(Option.isNone(s.push(voice)));
  const a = Option.getOrThrow(s.push(voice));
  assert.equal(a.pcm.length, 12000);
  assert.equal(a.start, 0);
  for (let i = 0; i < 3; i++) s.push(voice);
  for (let i = 0; i < 6; i++) assert(Option.isNone(s.push(silence)));
  const b = Option.getOrThrow(s.push(silence));
  assert.equal(b.start, 12);
  assert.equal(b.pcm.length, 1000);
  assert(Option.isNone(s.flush()));
});

const pcm16 = (samples: Float32Array) =>
  Int16Array.from(samples, (x) => Math.round(Math.max(-1, Math.min(1, x)) * 32767));

test('ring wrap preserves quiet pre-roll, sample order and ownership even after a multi-wrap push', () => {
  const rate = 1000, capacity = 12 * rate + 2048;
  const s = makeSegmenter(rate);
  const room = Float32Array.from({ length: capacity - 87 }, (_, i) => (i % 31 - 15) / 4096);
  const turn = Float32Array.from({ length: 128 }, (_, i) => (i % 25 - 12) / 8);
  assert(Option.isNone(s.push(room)));
  assert(Option.isNone(s.push(turn))); // straddles the end of the ring
  const first = Option.getOrThrow(s.flush());
  assert.equal(first.start, (room.length - 200) / rate);

  const oversized = Float32Array.from({ length: capacity * 2 + 17 }, (_, i) => (i % 97 - 48) / 39);
  const last = Option.getOrThrow(s.push(oversized));
  assert.equal(last.start, (room.length + turn.length + oversized.length - capacity) / rate);
  assert.deepEqual(last.pcm, pcm16(oversized.subarray(-capacity)));
  assert.deepEqual(first.pcm, pcm16(Float32Array.of(...room.subarray(-200), ...turn)));
  assert(Option.isNone(s.flush()));
});

test('a quiet-boundary emission requires strictly over 650 ms quiet and at least a second of audio', () => {
  const s = makeSegmenter(16_000);
  const nearThreshold = (n: number) => new Float32Array(n).fill(0.006001);
  const quiet = (n: number) => new Float32Array(n).fill(0.005999);
  assert(Option.isNone(s.push(nearThreshold(5600))));
  assert(Option.isNone(s.push(quiet(10400)))); // exactly 1 s total, exactly 650 ms quiet
  const a = Option.getOrThrow(s.push(quiet(1)));
  assert.equal(a.start, 0);
  assert.equal(a.pcm.length, 16001);

  assert(Option.isNone(s.push(nearThreshold(100))));
  assert(Option.isNone(s.push(quiet(15899)))); // enough quiet, one frame short of 1 s
  assert(Option.isNone(s.push(new Float32Array(0))));
  const b = Option.getOrThrow(s.push(quiet(1)));
  assert.equal(b.start, 16001 / 16000);
  assert.equal(b.pcm.length, 16000);
  assert(Option.isNone(s.flush()));
});

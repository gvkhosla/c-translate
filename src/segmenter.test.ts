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

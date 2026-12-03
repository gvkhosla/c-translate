import * as Option from 'effect/Option';

export interface Segment {
  start: number;
  pcm: Int16Array;
}

/** Synchronous DSP, not a fiber: the audio device requests a block every ~8 ms.
 * Keep a circular PCM window instead of allocating/copying an array per input block.
 * Make an owned transferable array only when a phrase is complete. */
export const makeSegmenter = (rate: number) => {
  const capacity = Math.ceil(12 * rate) + 2048,
    ring = new Int16Array(capacity),
    preroll = Math.ceil(0.2 * rate);
  let end = 0,
    size = 0,
    total = 0,
    quiet = 0,
    voice = false;
  const flush = (): Option.Option<Segment> => {
    const n = size,
      emit = voice && n > 0;
    size = quiet = 0;
    voice = false;
    if (!emit) return Option.none();
    const pcm = new Int16Array(n),
      first = (end + capacity - n) % capacity,
      span = Math.min(n, capacity - first);
    pcm.set(ring.subarray(first, first + span));
    if (span < n) pcm.set(ring.subarray(0, n - span), span);
    return Option.some({ start: (total - n) / rate, pcm });
  };
  const push = (data: Float32Array): Option.Option<Segment> => {
    if (!data.length) return Option.none();
    let energy = 0,
      cursor = end;
    for (let i = 0; i < data.length; i++) {
      const x = Math.max(-1, Math.min(1, data[i]));
      ring[cursor++] = Math.round(x * 32767);
      if (cursor === capacity) cursor = 0;
      energy += x * x;
    }
    end = cursor;
    size = Math.min(capacity, size + data.length);
    total += data.length;
    if (energy / data.length > 0.006 ** 2) {
      voice = true;
      quiet = 0;
    } else quiet += data.length;
    if (!voice) size = Math.min(size, preroll);
    return (voice && quiet > 0.65 * rate && size >= rate) || size >= 12 * rate
      ? flush()
      : Option.none();
  };
  return { push, flush };
};

// The 16 kHz AudioContext resamples the microphone before it reaches this worklet.
class Capture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.parts = [];
    this.size = this.clock = this.quiet = 0;
    this.voice = this.done = false;
    this.port.onmessage = ({ data }) => {
      if (data !== 'flush' || this.done) return;
      this.done = true;
      this.flush();
      // Messages on this port are ordered: done follows the final PCM buffer.
      this.port.postMessage({ done: true });
    };
  }
  flush() {
    if (this.voice && this.size) {
      const pcm = new Int16Array(this.size);
      let offset = 0;
      for (const part of this.parts) {
        pcm.set(part, offset);
        offset += part.length;
      }
      this.port.postMessage(
        { pcm, start: (this.clock - this.size) / sampleRate },
        [pcm.buffer],
      );
    }
    this.parts = [];
    this.size = this.quiet = 0;
    this.voice = false;
  }
  process(inputs) {
    if (this.done) return false;
    const data = inputs[0]?.[0];
    if (!data?.length) return true;
    const pcm = new Int16Array(data.length);
    let energy = 0;
    for (let i = 0; i < data.length; i++) {
      const x = Math.max(-1, Math.min(1, data[i]));
      pcm[i] = Math.round(x * 32767);
      energy += x * x;
    }
    this.parts.push(pcm);
    this.size += pcm.length;
    this.clock += pcm.length;
    if (Math.sqrt(energy / data.length) > 0.006) {
      this.voice = true;
      this.quiet = 0;
    } else this.quiet += pcm.length;
    if (!this.voice && this.size > 0.2 * sampleRate)
      this.size -= this.parts.shift().length;
    if (
      (this.voice &&
        this.quiet > 0.65 * sampleRate &&
        this.size >= sampleRate) ||
      this.size >= 12 * sampleRate
    )
      this.flush();
    return true;
  }
}
registerProcessor('local-capture', Capture);

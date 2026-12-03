import * as Option from 'effect/Option';
import { makeSegmenter, type Segment } from './segmenter.js';
// These globals exist only in AudioWorkletGlobalScope, not lib.dom's Window.
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, ctor: typeof Capture): void;
class Capture extends AudioWorkletProcessor {
  private readonly segments = makeSegmenter(sampleRate);
  private done = false;
  constructor() {
    super();
    this.port.onmessage = ({ data }) => {
      if (this.done || data !== 'flush') return;
      this.done = true;
      this.emit(this.segments.flush());
      this.port.postMessage({ done: true });
    };
  }
  private emit(segment: Option.Option<Segment>) {
    if (Option.isSome(segment)) {
      const { pcm, start } = segment.value;
      this.port.postMessage({ pcm, start }, [pcm.buffer as ArrayBuffer]);
    }
  }
  process(inputs: Float32Array[][]) {
    if (this.done) return false;
    const samples = inputs[0]?.[0];
    if (samples) this.emit(this.segments.push(samples));
    return true;
  }
}
registerProcessor('local-capture', Capture);

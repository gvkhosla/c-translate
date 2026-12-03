// AudioContext resamples the microphone to 16 kHz. Keep ~200ms of pre-roll.
class Capture extends AudioWorkletProcessor {
  constructor() {
    super(); this.parts = []; this.size = 0; this.clock = 0; this.quiet = 0; this.voice = false; this.done = false;
    this.port.onmessage = () => {this.done = true; this.flush(); this.port.postMessage({done:true});};
  }
  flush() {
    if (this.voice && this.size) {
      const pcm = new Int16Array(this.size); let n = 0;
      for (const part of this.parts) {pcm.set(part,n); n += part.length;}
      this.port.postMessage({pcm,start:(this.clock-this.size)/sampleRate}, [pcm.buffer]);
    }
    this.parts = []; this.size = this.quiet = 0; this.voice = false;
  }
  process(inputs) {
    if (this.done) return false;
    const data = inputs[0]?.[0]; if (!data) return true;
    const pcm = new Int16Array(data.length); let energy = 0;
    for (let i=0;i<data.length;i++) {const x = Math.max(-1,Math.min(1,data[i])); pcm[i] = Math.round(x*32767); energy += x*x;}
    this.parts.push(pcm); this.size += pcm.length; this.clock += pcm.length;
    if (Math.sqrt(energy/data.length) > .006) {this.voice = true; this.quiet = 0;} else this.quiet += pcm.length;
    if (!this.voice && this.size > .2*sampleRate) this.size -= this.parts.shift().length;
    if ((this.quiet > .65*sampleRate && this.voice && this.size >= sampleRate) || this.size >= 12*sampleRate) this.flush();
    return true;
  }
}
registerProcessor('local-capture', Capture);

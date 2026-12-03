import { spawn } from 'node:child_process';

/** One model load per recording, private length-framed PCM over stdio. */
export async function openWhisper(
  binary: string,
  model: string,
  lifetime: AbortSignal,
) {
  lifetime.throwIfAborted();
  const proc = spawn(binary, [model], { stdio: ['pipe', 'pipe', 'ignore'] });
  let input: Buffer = Buffer.alloc(0),
    closed = false;
  let reply: ((text: string) => void) | undefined,
    fail: ((err: Error) => void) | undefined;
  function dispose() {
    if (closed) return;
    closed = true;
    lifetime.removeEventListener('abort', dispose);
    fail?.(new Error('Local transcriber stopped.'));
    proc.kill('SIGKILL');
  }
  proc.on('error', dispose);
  proc.on('exit', dispose);
  proc.stdin.on('error', dispose);
  lifetime.addEventListener('abort', dispose, { once: true });
  proc.stdout.on('data', (b: Buffer) => {
    input = Buffer.concat([input, b]);
    if (input.length < 4) return;
    const n = input.readUInt32LE();
    if (n > 1024 * 1024 || !reply) {
      dispose();
      return;
    }
    if (input.length < 4 + n) return;
    const text = input.toString('utf8', 4, 4 + n);
    input = input.subarray(4 + n);
    reply(text);
  });
  function response(signal: AbortSignal): Promise<string> {
    if (closed || reply || signal.aborted)
      return Promise.reject(new Error('Local transcriber is unavailable.'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(dispose, 120000);
      function release() {
        clearTimeout(timer);
        reply = fail = undefined;
        signal.removeEventListener('abort', dispose);
      }
      reply = (text) => {
        release();
        resolve(text.trim());
      };
      fail = (e) => {
        release();
        reject(e);
      };
      signal.addEventListener('abort', dispose, { once: true });
    });
  }
  try {
    if ((await response(lifetime)) !== 'ready')
      throw Error('Unexpected Whisper response.');
  } catch {
    dispose();
    throw Error(
      'Whisper could not load this model. Choose a whisper.cpp GGML model and try again.',
    );
  }
  return {
    dispose,
    async decode(pcm: Int16Array, signal: AbortSignal) {
      if (!pcm.length || pcm.length > 320000)
        throw Error('Invalid segment length.');
      const pending = response(signal);
      if (closed || signal.aborted) return pending;
      const h = Buffer.alloc(4);
      h.writeUInt32LE(pcm.byteLength);
      proc.stdin.write(h);
      proc.stdin.write(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength));
      return pending;
    },
  };
}

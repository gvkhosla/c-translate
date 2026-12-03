import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';

let scratch: string, worker: string, addon: string;
before(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'meeting-sketch-worker-'));
  worker = join(scratch, 'worker.cjs');
  addon = join(scratch, 'addon.cjs');
  await build({
    entryPoints: ['src/native-worker.ts'],
    outfile: worker,
    platform: 'node',
    format: 'cjs',
    bundle: true,
  });
  await writeFile(
    addon,
    `
    exports.WhisperContext = class {
      constructor({ filePath }) { this.wait = filePath === 'wait'; console.error('load'); }
      transcribeData(pcm) {
        if (!(pcm instanceof ArrayBuffer)) throw Error('Expected whole PCM ArrayBuffer');
        console.error('decode');
        const result = '✓ ' + pcm.byteLength + ':' + new DataView(pcm).getInt16(0, true);
        return {
          promise: this.wait ? new Promise(() => {}) : Promise.resolve({result, isAborted: false}),
          stop: async () => { console.error('stop'); },
        };
      }
      async release() { console.error('release'); }
    };
  `,
  );
});
after(async () => {
  if (scratch) await rm(scratch, { recursive: true, force: true });
});

const header = (size: number) => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(size);
  return bytes;
};
const frame = (data: Buffer) => Buffer.concat([header(data.length), data]);
const run = (input: Buffer) => {
  const child = spawnSync(process.execPath, [worker, 'model', addon], {
    input,
    timeout: 5000,
  });
  if (child.error) throw child.error;
  return child;
};

test('native-worker frames ready and one UTF-8 reply per PCM frame with a single model load', () => {
  const large = Buffer.alloc(640000);
  large.writeInt16LE(-32768);
  const child = run(
    Buffer.concat([frame(Buffer.from([0xff, 0x7f])), frame(large)]),
  );
  assert.equal(child.status, 0);
  assert.equal(child.stderr.toString(), 'load\ndecode\ndecode\nrelease\n');
  assert.deepEqual(
    child.stdout,
    Buffer.concat(
      ['ready', '✓ 2:32767', '✓ 640000:-32768'].map((s) =>
        frame(Buffer.from(s)),
      ),
    ),
  );
});

test('native-worker rejects invalid or incomplete framing before decode and releases the model', () => {
  for (const input of [
    header(0),
    header(3),
    header(640002),
    Buffer.alloc(2),
    Buffer.concat([header(4), Buffer.alloc(2)]),
  ]) {
    const child = run(input);
    assert.ok(child.status !== null && child.status > 0);
    assert.deepEqual(child.stdout, frame(Buffer.from('ready')));
    assert.equal(child.stderr.toString(), 'load\nrelease\n');
  }
});

test(
  'native-worker interrupts the active transcription before releasing its context',
  { timeout: 5000 },
  async (t) => {
    const child = spawn(process.execPath, [worker, 'wait', addon]);
    t.after(() => {
      child.kill('SIGKILL');
    });
    const closed = once(child, 'close');
    child.stdin.write(frame(Buffer.alloc(2)));
    const trace: string[] = [];
    for await (const event of createInterface({ input: child.stderr })) {
      trace.push(event);
      if (event === 'decode') child.kill('SIGTERM');
    }
    assert.deepEqual(await closed, [0, null]);
    assert.deepEqual(trace, ['load', 'decode', 'stop', 'release']);
  },
);

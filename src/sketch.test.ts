import * as NodeContext from '@effect/platform-node/NodeContext';
import { Effect, Fiber, TestClock, TestContext, TestServices } from 'effect';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Card } from './domain.js';
import { makeSketch } from './sketch.js';

// Stand-ins for the subscription CLIs. Inspect only synthetic credential names, never their values.
const provider = `#!${process.execPath}
const fs = require('node:fs');
process.on('SIGTERM', () => {});
fs.writeFileSync(process.env.SKETCH_PROBE, JSON.stringify({ cwd: process.cwd(), pid: process.pid }));
if (['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'].some(key => key in process.env)) process.exit(1);
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { prompt += chunk });
process.stdin.on('end', () => {
  const { speech, prior } = JSON.parse(prompt.split('\\n').at(-1));
  if (speech === 'overflow' || speech === 'hang') {
    if (speech === 'overflow') process.stdout.write('x'.repeat(256001));
    setInterval(() => {}, 60000);
    return;
  }
  if (speech === 'large file') {
    fs.writeFileSync(process.argv[process.argv.indexOf('-o') + 1], '€'.repeat(86000));
    return;
  }
  if (speech === 'not signed in') process.exit(1);
  if (speech === 'malformed') { process.stdout.write('{}'); return; }
  let answer;
  if (speech === 'No change.') answer = null;
  else if (speech.includes('cancel the plan')) answer = {
    read: 'Cancellation timing is unclear.', steps: ['Cancel the plan'],
    check: 'When does access end?', source: 'fabricated quote',
    fork: { term: 'cancel', alternatives: ['End access now', 'Keep access until renewal'] }
  };
  else if (speech === 'Missing question.') answer = {
    ...prior, check: ''
  };
  else if (speech === 'Keep access until renewal.' && prior.fork.term === 'cancel') answer = {
    read: 'Cancellation stops the next renewal.', steps: ['Cancel the plan', prior.fork.alternatives[1]], check: ''
  };
  else answer = { read: speech, steps: prior.steps, check: '' };
  const card = JSON.stringify(answer);
  const output = process.argv.indexOf('-o');
  if (output !== -1) {
    fs.writeFileSync(process.argv[output + 1], card);
    process.stdout.write('irrelevant Codex status output');
  } else {
    process.stderr.write(Buffer.alloc(512000), () => {
      process.stdout.write('\`\`\`json\\n' + card + '\\n\`\`\`');
    });
  }
});`;

test(
  'Sketch uses subscription-only children, reads each output channel and releases the temporary workspace',
  { timeout: 5000 },
  async (t) => {
    const bin = await mkdtemp(join(tmpdir(), 'sketch-cli-test-'));
    t.after(() => rm(bin, { recursive: true, force: true }));
    const probe = join(bin, 'probe');
    for (const [key, value] of Object.entries({
      PATH: `${bin}:${process.env.PATH}`,
      SKETCH_PROBE: probe,
      OPENAI_API_KEY: 'test',
      ANTHROPIC_API_KEY: 'test',
      ANTHROPIC_AUTH_TOKEN: 'test',
    })) {
      const before = process.env[key];
      process.env[key] = value;
      t.after(() => {
        if (before === undefined) delete process.env[key];
        else process.env[key] = before;
      });
    }
    for (const name of ['codex', 'claude'])
      await writeFile(join(bin, name), provider, { mode: 0o700 });
    const prior = { read: 'previous', steps: ['first', 'second'], check: '?' };
    const run = (name: 'codex' | 'claude', text: string, context: Card | null = prior) =>
      Effect.runPromise(
        makeSketch(name, text, context).pipe(Effect.provide(NodeContext.layer)),
      );
    const assertReleased = async () => {
      const { cwd, pid } = JSON.parse(await readFile(probe, 'utf8'));
      assert.equal(existsSync(cwd), false);
      assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    };
    for (const name of ['codex', 'claude'] as const) {
      const speech = 'clarifié\n"now"';
      assert.deepEqual(await run(name, speech), {
        read: speech,
        steps: prior.steps,
        check: '',
        source: speech,
      });
      const ambiguous = '  Let them\ncancel the plan.  ';
      const first = await run(name, ambiguous, null);
      assert.deepEqual(first, {
        read: 'Cancellation timing is unclear.', steps: ['Cancel the plan'],
        check: 'When does access end?', source: ambiguous,
        fork: { term: 'cancel', alternatives: ['End access now', 'Keep access until renewal'] },
      });
      assert.equal(await run(name, 'No change.', first), null);
      await assert.rejects(run(name, 'Missing question.', first), /invalid card/);
      const clarification = 'Keep access until renewal.';
      assert.deepEqual(await run(name, clarification, first), {
        read: 'Cancellation stops the next renewal.',
        steps: ['Cancel the plan', 'Keep access until renewal'],
        check: '', source: clarification,
      });
      await assertReleased();
    }
    await assert.rejects(
      run('claude', 'not signed in'),
      /sign-in and subscription/,
    );
    await assert.rejects(run('claude', 'malformed'), /invalid card/);
    await assert.rejects(run('claude', 'overflow'), /output exceeded/);
    await assertReleased();
    await assert.rejects(run('codex', 'large file'), /output exceeded/);
    await assertReleased();
    await rm(probe);
    await Effect.runPromise(
      Effect.gen(function* () {
        const child = yield* Effect.fork(makeSketch('claude', 'hang', prior));
        while (!existsSync(probe))
          yield* TestServices.provideLive(Effect.sleep('10 millis'));
        yield* TestClock.adjust('1 minute');
        assert.match(
          (yield* Effect.flip(Fiber.join(child))).message,
          /Sketch provider timed out/,
        );
      }).pipe(
        Effect.provide(NodeContext.layer),
        Effect.provide(TestContext.TestContext),
      ),
    );
    await assertReleased();
  },
);

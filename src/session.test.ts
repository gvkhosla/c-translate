import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import {
  MAX_PENDING_PHRASES,
  type Card,
  type SessionEvent,
} from './session.js';

import { Effect, Scope, Exit } from 'effect';
import { io } from './domain.js';
import { makeRecordings } from './recordings.js';
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

// A rendezvous for each fake invocation: no polling, timers, or assumed inference latency.
function inbox<T>() {
  const pending: T[] = [],
    waiting: ((value: T) => void)[] = [];
  const history: T[] = [];
  return {
    history,
    send(value: T) {
      history.push(value);
      const take = waiting.shift();
      if (take) take(value);
      else pending.push(value);
    },
    next(): Promise<T> {
      return pending.length
        ? Promise.resolve(pending.shift()!)
        : new Promise((resolve) => waiting.push(resolve));
    },
  };
}

function fake<A, R>() {
  const calls = inbox<
    { arg: A; signal: AbortSignal } & ReturnType<typeof deferred<R>>
  >();
  return {
    calls,
    run(arg: A, signal: AbortSignal) {
      const reply = deferred<R>();
      calls.send({ arg, signal, ...reply });
      return reply.promise; // Intentionally ignores abort: stale completions must still be harmless.
    },
  };
}

const pcm = (n: number) => Int16Array.of(n);
const card: Card = {
  read: 'Cancel renewal',
  steps: ['Cancel', 'Keep access'],
  check: 'Until when?',
};
const scopes: Scope.CloseableScope[] = [];
afterEach(async () => {
  for (const scope of scopes.splice(0))
    await Effect.runPromise(Scope.close(scope, Exit.void));
});
async function setup() {
  const decode = fake<Int16Array, string>();
  const sketch = fake<{ notes: string; prior: Card | null; recent: readonly string[] }, Card | null>();
  const events = inbox<SessionEvent>();
  const scope = await Effect.runPromise(Scope.make());
  scopes.push(scope);
  const host = await Effect.runPromise(
    makeRecordings(
      Effect.succeed({
        decode: (pcm) => io('decode', (signal) => decode.run(pcm, signal)),
        sketch: (notes, prior, recent) =>
          io('sketch', (signal) => sketch.run({ notes, prior, recent }, signal)),
        onEvent: (e) => Effect.sync(() => events.send(e)),
      }),
    ).pipe(Scope.extend(scope)),
  );
  await Effect.runPromise(host.start);
  const session = {
    push: (p: Int16Array, t: number, share = true) =>
      Effect.runPromise(host.push(p, t, share)),
    setSketch: (on: boolean) => Effect.runPromise(host.setSketch(on)),
    stop: () => Effect.runPromise(host.stop),
    discard: () => Effect.runPromise(host.discard),
  };
  async function phrase(start: number, text: string) {
    await session.push(pcm(start), start);
    (await decode.calls.next()).resolve(text);
    assert.deepEqual(await events.next(), { type: 'line', start, text });
  }
  return {
    session,
    decodes: decode.calls,
    sketches: sketch.calls,
    events,
    phrase,
  };
}

const guard = { timeout: 5000 };

test(
  'stop seals input and drains exactly the accepted FIFO, including a reported decoder failure',
  guard,
  async () => {
    const { session, decodes, events } = await setup();
    for (let i = 0; i < MAX_PENDING_PHRASES; i++) {
      const samples = pcm(i);
      await session.push(samples, i);
      samples[0] = -1;
    }
    await assert.rejects(session.push(pcm(99), 99), /backlog full/i);
    let done = false;
    const stopped = session.stop().then(() => {
      done = true;
    });
    await assert.rejects(session.push(pcm(100), 100), /closed/i);
    for (let i = 0; i < MAX_PENDING_PHRASES; i++) {
      const call = await decodes.next();
      assert.equal(done, false);
      assert.equal(call.arg[0], i);
      if (i === 1) call.reject(new Error('local failure'));
      else call.resolve(`  phrase ${i}  `);
      assert.deepEqual(
        await events.next(),
        i === 1
          ? { type: 'error', message: 'local failure' }
          : { type: 'line', text: `phrase ${i}`, start: i },
      );
    }
    await stopped;
    await session.stop();
    assert.equal(decodes.history.length, MAX_PENDING_PHRASES);
  },
);

test(
  'discard aborts both in-flight operations and ignores uncooperative late replies and queued PCM',
  guard,
  async () => {
    const { session, decodes, sketches, events, phrase } = await setup();
    await session.setSketch(true);
    await phrase(0, 'first');
    const remote = await sketches.next();
    await session.push(pcm(1), 1);
    const local = await decodes.next();
    await session.push(pcm(2), 2);
    await session.discard();
    assert.equal(local.signal.aborted, true);
    assert.equal(remote.signal.aborted, true);
    local.reject(new Error('late local failure'));
    remote.resolve(card);
    await nextTurn();
    assert.equal(events.history.length, 1);
    assert.equal(decodes.history.length, 2);
    await assert.rejects(session.push(pcm(3), 3), /closed/i);
    await Promise.all([session.discard(), session.stop()]);
  },
);

test(
  'discard can preempt stop while local decoding is blocked',
  guard,
  async () => {
    const { session, decodes, events } = await setup();
    await session.push(pcm(0), 0);
    const local = await decodes.next();
    const stopped = session.stop();
    await session.discard();
    await stopped;
    assert.equal(local.signal.aborted, true);
    assert.deepEqual(events.history, []);
  },
);

test(
  'only audio accepted in the current opt-in can be sent; old text, requests and cards cannot cross toggles',
  guard,
  async () => {
    const { session, decodes, sketches, events, phrase } = await setup();
    await session.push(pcm(0), 0);
    const before = await decodes.next();
    await session.setSketch(true);
    before.resolve('before consent');
    await events.next();
    // A phrase begun before consent can arrive afterward: transcribe, never send it.
    await session.push(pcm(0), 0, false);
    (await decodes.next()).resolve('straddles consent');
    assert.deepEqual(await events.next(), {
      type: 'line',
      start: 0,
      text: 'straddles consent',
    });
    await phrase(1, 'eligible');
    const first = await sketches.next();
    assert.deepEqual(first.arg, { notes: 'eligible', prior: null, recent: [] });
    first.resolve(card);
    assert.deepEqual(await events.next(), { type: 'card', card });
    for (const [start, notes, recent] of [
      [2, 'no change', ['eligible']],
      [3, 'still no change', ['eligible', 'no change']],
    ] as const) {
      await phrase(start, notes);
      const call = await sketches.next();
      assert.deepEqual(call.arg, { notes, prior: card, recent });
      call.resolve(null);
    }
    await phrase(4, 'revision');
    const revision = await sketches.next();
    assert.deepEqual(revision.arg, {
      notes: 'revision', prior: card, recent: ['no change', 'still no change'],
    });
    await phrase(5, 'queued in old consent');
    await session.push(pcm(6), 6);
    const oldAudio = await decodes.next();
    await session.setSketch(false);
    await session.setSketch(true);
    assert.equal(revision.signal.aborted, true);
    revision.reject(new Error('stale failure'));
    oldAudio.resolve('accepted under old consent');
    assert.deepEqual(await events.next(), {
      type: 'line',
      start: 6,
      text: 'accepted under old consent',
    });
    await phrase(7, 'fresh');
    assert.deepEqual((await sketches.next()).arg, {
      notes: 'fresh',
      prior: null,
      recent: [],
    });
    await session.stop();
    assert.equal(sketches.history.length, 5);
  },
);

test(
  'a sketch failure pauses cloud only and re-enabling does not replay pending notes or prior',
  guard,
  async () => {
    const { session, sketches, events, phrase } = await setup();
    await session.setSketch(true);
    await phrase(1, 'first');
    (await sketches.next()).resolve(card);
    await events.next();
    await phrase(2, 'second');
    const broken = await sketches.next();
    await phrase(3, 'waiting');
    broken.reject(new Error('offline'));
    assert.deepEqual(await events.next(), {
      type: 'sketchError',
      message: 'offline',
    });
    await phrase(4, 'private');
    await session.setSketch(true);
    await phrase(5, 'new opt-in');
    assert.deepEqual((await sketches.next()).arg, {
      notes: 'new opt-in',
      prior: null,
      recent: [],
    });
    await session.stop();
    assert.equal(sketches.history.length, 3);
  },
);

test(
  'a stalled cloud request cannot block local lines or stop; draining local audio is never sent',
  guard,
  async () => {
    const { session, decodes, sketches, events, phrase } = await setup();
    await session.setSketch(true);
    await phrase(1, 'first');
    const cloud = await sketches.next();
    await phrase(2, 'second');
    await session.push(pcm(3), 3);
    const last = await decodes.next();
    const stopped = session.stop();
    last.resolve('last');
    await stopped;
    assert.equal(cloud.signal.aborted, true);
    cloud.resolve(card);
    await nextTurn();
    assert.deepEqual(
      events.history.map((e) => e.type),
      ['line', 'line', 'line'],
    );
    assert.equal(sketches.history.length, 1);
  },
);

test(
  'a full sketch backlog visibly pauses sketches without losing local lines',
  guard,
  async () => {
    const { session, sketches, events, phrase } = await setup();
    await session.setSketch(true);
    await phrase(0, 'first');
    const cloud = await sketches.next();
    for (let i = 1; i <= 6; i++) await phrase(i, `queued ${i}`);
    const failure = await events.next();
    assert.equal(failure.type, 'sketchError');
    await phrase(7, 'still decoding');
    await session.stop();
    assert.equal(cloud.signal.aborted, true);
    assert.equal(sketches.history.length, 1);
  },
);

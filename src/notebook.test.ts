import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Chunk, Deferred, Effect, Fiber, Stream } from 'effect';
import {
  canExport,
  makeNotebook,
  type NotebookPorts,
} from './renderer/notebook.js';
import type { Segment } from './renderer/microphone.js';
import type { SessionEvent } from './session.js';

const card = { read: 'A reading', steps: ['A step'], check: '' };
const line = (text: string): SessionEvent => ({ type: 'line', start: 5, text });
const segment = (start: number): Segment => ({ start, pcm: new Int16Array(1) });
function fixture(overrides: Partial<NotebookPorts> = {}) {
  const listeners: ((e: SessionEvent) => Effect.Effect<void>)[] = [];
  const segments: ((s: Segment) => Effect.Effect<void>)[] = [];
  const saves: string[] = [],
    released: string[] = [];
  const ports: NotebookPorts = {
    desktop: true,
    config: Effect.succeed({
      ready: true,
      model: 'test',
      provider: 'codex',
      problem: '',
    }),
    start: Effect.void,
    stop: Effect.void,
    discard: Effect.void,
    chooseModel: Effect.void,
    push: () => Effect.void,
    setSketch: () => Effect.void,
    save: (text) =>
      Effect.sync(() => {
        saves.push(text);
        return true;
      }),
    ask: () => Effect.succeed(true),
    closeDialog: Effect.void,
    listen: (cb) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          listeners.push(cb);
        }),
        () =>
          Effect.sync(() => {
            released.push('listener');
          }),
      ),
    microphone: (cb) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          segments.push(cb);
          return { clock: () => 10, flush: Effect.void };
        }),
        () =>
          Effect.sync(() => {
            released.push('mic');
          }),
      ),
    ...overrides,
  };
  return {
    notebook: makeNotebook(ports),
    listeners,
    segments,
    saves,
    released,
  };
}

test('demo publishes the original example, correction and replay as complete snapshots', () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { notebook, saves } = fixture({ desktop: false });
      const n = yield* notebook;
      const subscribed = yield* Deferred.make<void>();
      const snapshots = yield* Effect.fork(
        n.changes.pipe(
          Stream.tap(() => Deferred.succeed(subscribed, undefined)),
          Stream.take(3),
          Stream.runCollect,
        ),
      );
      yield* Deferred.await(subscribed);
      yield* n.togglePresent;
      yield* n.primary;
      const [first, presenting, correction] = yield* Fiber.join(snapshots);
      assert.equal(first.lines.length, 1);
      assert.match(first.card!.check, /Does access end immediately/);
      assert.equal(presenting.presenting, true);
      assert.equal(correction.presenting, true);
      assert.equal(correction.lines.length, 2);
      assert.match(
        correction.card!.read,
        /Access continues through the paid period/,
      );
      yield* n.exportTranscript;
      assert.match(
        saves[0],
        /^\[00:00\] Canceling[^\n]*\n\[00:07\] Right,[^\n]*\n$/,
      );
      yield* n.primary;
      assert.equal((yield* n.read).lines.length, 1);
      assert.equal((yield* n.read).presenting, false);
    }),
  ));

test('human wording stays attributed to the reading, not the transcript or a later card', () =>
  Effect.runPromise(Effect.gen(function* () {
    const { notebook, saves } = fixture({ desktop: false });
    const n = yield* notebook;
    const first = (yield* n.read).card!;
    assert.equal(yield* n.recordWording(first, '   '), false);
    assert.equal(yield* n.recordWording(first, '  Keep paid access.  '), true);
    yield* n.primary;
    assert.deepEqual((yield* n.read).followUp, { card: first, answer: 'Keep paid access.' });
    assert.equal(yield* n.recordWording(first, 'stale form'), false);
    yield* n.exportTranscript;
    assert(!saves[0].includes('Keep paid access.'));
    yield* n.primary;
    assert.equal((yield* n.read).followUp, null);
  })));

test('an open question survives a new reading until the room records its answer', () =>
  Effect.runPromise(Effect.gen(function* () {
    const { notebook, saves } = fixture({ desktop: false });
    const n = yield* notebook;
    const first = (yield* n.read).card!;
    assert.equal(yield* n.pinQuestion(first), true);
    assert.equal(yield* n.pinQuestion(first), false);
    yield* n.primary;
    const current = (yield* n.read).card!;
    assert.notEqual(current, first);
    assert.deepEqual((yield* n.read).followUp, { card: first, answer: null });
    assert.equal(yield* n.recordWording(current, 'Wrong question'), false);
    yield* n.togglePresent;
    assert.equal(yield* n.recordWording(first, 'Not while presenting'), false);
    yield* n.leavePresentation;
    assert.equal(yield* n.recordWording(first, 'Paid access ends on June 30.'), true);
    assert.deepEqual((yield* n.read).followUp, {
      card: first,
      answer: 'Paid access ends on June 30.',
    });
    assert.equal(yield* n.recordWording(first, 'No silent overwrite'), false);
    yield* n.exportTranscript;
    assert.doesNotMatch(saves[0], /June 30/);
    yield* n.primary;
    assert.equal((yield* n.read).followUp, null);
    assert.equal(yield* n.pinQuestion(first), false);
  })));

test('separate consent gates segments by mic time and cards by the live opt-in; stop retains, discard clears', () =>
  Effect.runPromise(
    Effect.gen(function* () {
      let answer = false;
      const accepted = yield* Deferred.make<void>();
      const shared: boolean[] = [];
      const f = fixture({
        ask: () => Effect.sync(() => answer),
        push: (s, share) =>
          Effect.gen(function* () {
            shared.push(share);
            if (s.start === 10) yield* Deferred.succeed(accepted, undefined);
          }),
      });
      const n = yield* f.notebook;
      yield* n.initialize;
      yield* n.primary;
      assert.equal(f.listeners.length, 0);
      answer = true;
      yield* n.primary;
      const event = f.listeners[0],
        send = f.segments[0];
      yield* event(line('Private transcript'));
      yield* event({ type: 'card', card });
      assert.equal((yield* n.read).card, null);
      answer = false;
      yield* n.toggleSketch;
      assert.equal((yield* n.read).consentFrom, null);
      answer = true;
      yield* n.toggleSketch;
      yield* send(segment(9));
      yield* send(segment(10));
      yield* Deferred.await(accepted);
      yield* event({ type: 'card', card });
      yield* n.toggleSketch;
      yield* send(segment(11));
      yield* event({ type: 'card', card: { ...card, read: 'late' } });
      yield* n.primary;
      const finished = yield* n.read;
      assert.equal(finished.lifecycle.phase, 'finished');
      assert.equal(finished.card, card);
      assert.deepEqual(shared, [false, true, false]);
      assert.deepEqual(f.released, ['mic', 'listener']);
      yield* event(line('Late'));
      assert(canExport(yield* n.read));
      yield* n.primary;
      assert.deepEqual(f.saves, ['[00:05] Private transcript\n']);
      yield* n.secondary;
      assert.equal((yield* n.read).lifecycle.phase, 'idle');
      assert.equal((yield* n.read).lines.length, 0);
      yield* n.primary;
      yield* event(line('From the previous recording'));
      yield* send(segment(12));
      assert.equal((yield* n.read).lines.length, 0);
      yield* n.shutdown;
      assert.equal(shared.length, 3);
    }),
  ));

test(
  'stop closes consent and waits for the flushed push before sealing the transcript',
  { timeout: 3000 },
  () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const pushing = yield* Deferred.make<void>(),
          ack = yield* Deferred.make<void>();
        const asking = yield* Deferred.make<void>(),
          answer = yield* Deferred.make<boolean>();
        let stopCalls = 0,
          sketchCalls = 0;
        const f = fixture({
          ask: (label) =>
            label !== 'Separate consent'
              ? Effect.succeed(true)
              : Deferred.succeed(asking, undefined).pipe(
                  Effect.zipRight(Deferred.await(answer)),
                ),
          closeDialog: Deferred.succeed(answer, false).pipe(Effect.asVoid),
          setSketch: () =>
            Effect.sync(() => {
              sketchCalls++;
            }),
          microphone: (send) =>
            Effect.succeed({ clock: () => 10, flush: send(segment(10)) }),
          push: () =>
            Deferred.succeed(pushing, undefined).pipe(
              Effect.zipRight(Deferred.await(ack)),
            ),
          stop: Effect.suspend(() => {
            stopCalls++;
            return f.listeners[0](line('Flushed phrase'));
          }),
        });
        const n = yield* f.notebook;
        yield* n.initialize;
        yield* n.primary;
        const consent = yield* Effect.fork(n.toggleSketch);
        yield* Deferred.await(asking);
        const stopping = yield* Effect.fork(n.primary);
        yield* Deferred.await(pushing);
        yield* Fiber.join(consent);
        assert.equal((yield* n.read).lifecycle.phase, 'finishing');
        assert.equal(stopCalls, 0);
        assert.equal(sketchCalls, 0);
        yield* Deferred.succeed(ack, undefined);
        yield* Fiber.join(stopping);
        assert.equal(stopCalls, 1);
        const finished = yield* n.read;
        assert.equal(finished.lifecycle.phase, 'finished');
        assert.equal(Chunk.unsafeHead(finished.lines).text, 'Flushed phrase');
      }),
    ),
);

test(
  'discard fences a suspended stop and stale sketch acknowledgement across restart',
  { timeout: 3000 },
  () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const toggling = yield* Deferred.make<void>(),
          sketchAck = yield* Deferred.make<void>();
        const stopping = yield* Deferred.make<void>(),
          stopAck = yield* Deferred.make<void>();
        const f = fixture({
          stop: Deferred.succeed(stopping, undefined).pipe(
            Effect.zipRight(Deferred.await(stopAck)),
          ),
          setSketch: () =>
            Deferred.succeed(toggling, undefined).pipe(
              Effect.zipRight(Deferred.await(sketchAck)),
            ),
        });
        const n = yield* f.notebook;
        yield* n.initialize;
        yield* n.primary;
        const toggle = yield* Effect.fork(n.toggleSketch);
        yield* Deferred.await(toggling);
        const stop = yield* Effect.fork(n.primary);
        yield* Deferred.await(stopping);
        yield* n.secondary;
        yield* n.primary;
        yield* Deferred.succeed(stopAck, undefined);
        yield* Deferred.succeed(sketchAck, undefined);
        yield* Fiber.join(stop);
        yield* Fiber.join(toggle);
        const next = yield* n.read;
        assert.equal(next.lifecycle.phase, 'recording');
        assert.equal(next.consentFrom, null);
        assert.equal(next.sketchRequest, null);
        yield* n.shutdown;
      }),
    ),
);

test('provider pause fences the old toggle reply even during a new opt-in in the same capture', () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const first = yield* Deferred.make<void>(),
        second = yield* Deferred.make<void>();
      const ackFirst = yield* Deferred.make<void>(),
        ackSecond = yield* Deferred.make<void>();
      let requests = 0;
      const f = fixture({
        setSketch: () =>
          ++requests === 1
            ? Deferred.succeed(first, undefined).pipe(
                Effect.zipRight(Deferred.await(ackFirst)),
              )
            : Deferred.succeed(second, undefined).pipe(
                Effect.zipRight(Deferred.await(ackSecond)),
              ),
      });
      const n = yield* f.notebook;
      yield* n.initialize;
      yield* n.primary;
      const old = yield* Effect.fork(n.toggleSketch);
      yield* Deferred.await(first);
      yield* f.listeners[0]({ type: 'sketchError', message: 'Unavailable' });
      const next = yield* Effect.fork(n.toggleSketch);
      yield* Deferred.await(second);
      yield* Deferred.succeed(ackFirst, undefined);
      yield* Fiber.join(old);
      yield* f.listeners[0]({ type: 'card', card });
      assert.equal((yield* n.read).card, null);
      assert.equal((yield* n.read).consentFrom, null);
      yield* Deferred.succeed(ackSecond, undefined);
      yield* Fiber.join(next);
      assert.equal((yield* n.read).consentFrom, 10);
      yield* n.shutdown;
    }),
  ));

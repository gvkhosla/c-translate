import { Cause, Effect, Exit, Fiber, Queue } from 'effect';

export interface Card {
  read: string;
  steps: string[];
  check: string;
}

export type SessionEvent =
  | { type: 'line'; start: number; text: string }
  | { type: 'card'; card: Card }
  | { type: 'error'; message: string }
  | { type: 'sketchError'; message: string };

export interface SessionDeps {
  decode(pcm: Int16Array, signal: AbortSignal): Promise<string>;
  sketch(
    notes: string,
    prior: Card | null,
    signal: AbortSignal,
  ): Promise<Card | null>;
  /** Synchronous, non-throwing observer. Sketch errors never stop local decoding. */
  onEvent(event: SessionEvent): void;
}

/** Maximum number of accepted local phrases, including the one being decoded. */
export const MAX_PENDING_PHRASES = 5;
const MAX_WAITING_SKETCHES = 5;

export interface Session {
  /**
   * Copy and accept one phrase (start in seconds), or reject if full/closed. Does not wait for inference.
   * Each nonblank result emits a line; a decoder failure emits an error and the next phrase proceeds.
   */
  push(pcm: Int16Array, start: number, shareable?: boolean): Promise<void>;
  /** Terminal. Cancel cloud work and drain every accepted local phrase in order. Idempotent. */
  stop(): Promise<void>;
  /** Terminal. Abort both lanes, drop queued work, and suppress all subsequent events. May preempt stop. */
  discard(): Promise<void>;
  /**
   * Initially off. Only text from audio pushed during this uninterrupted opt-in can be sent, never PCM.
   * Disabling forgets queued text and prior cards, and aborts but cannot recall a sent request.
   * A failure or more than five waiting sketch lines emits sketchError and ends the opt-in.
   * No effect on closed sessions.
   */
  setSketch(enabled: boolean): Promise<void>;
}

interface Phrase {
  pcm: Int16Array;
  start: number;
  consent: number | undefined;
}

interface SketchWorker {
  consent: number;
  notes: Queue.Queue<string>;
  fiber: Fiber.RuntimeFiber<void>;
}

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Start an independent local FIFO and, only on opt-in, a separate cancelable sketch FIFO. */
export async function createSession(deps: SessionDeps): Promise<Session> {
  // One extra slot is reserved for the stop marker even when every audio slot is occupied.
  const audio = Effect.runSync(
    Queue.bounded<Phrase | null>(MAX_PENDING_PHRASES + 1),
  );
  let outstanding = 0;
  let accepting = true;
  let discarded = false;
  let consent = 0;
  let cloud: SketchWorker | undefined;

  function disableSketch() {
    const old = cloud;
    cloud = undefined;
    return old ? Fiber.interrupt(old.fiber).pipe(Effect.asVoid) : Effect.void;
  }

  function enableSketch() {
    const epoch = ++consent;
    const notes = Effect.runSync(Queue.bounded<string>(MAX_WAITING_SKETCHES));
    const fiber = Effect.runFork(
      Effect.gen(function* () {
        let prior: Card | null = null;
        for (;;) {
          const text = yield* Queue.take(notes);
          if (cloud?.consent !== epoch) return;
          const result = yield* Effect.either(
            Effect.tryPromise({
              try: (signal) => deps.sketch(text, prior, signal),
              catch: message,
            }),
          );
          if (cloud?.consent !== epoch) return;
          if (result._tag === 'Left') {
            cloud = undefined; // Forget unsent notes and prior; retry requires fresh consent.
            deps.onEvent({ type: 'sketchError', message: result.left });
            return;
          }
          if (result.right !== null) {
            prior = result.right;
            deps.onEvent({ type: 'card', card: prior });
          }
        }
      }),
    );
    cloud = { consent: epoch, notes, fiber };
  }

  const decoder = Effect.runFork(
    Effect.gen(function* () {
      for (;;) {
        const phrase = yield* Queue.take(audio);
        if (phrase === null || discarded) return;
        const result = yield* Effect.either(
          Effect.tryPromise({
            try: (signal) => deps.decode(phrase.pcm, signal),
            catch: message,
          }),
        );
        outstanding--;
        if (discarded) return;
        if (result._tag === 'Left') {
          deps.onEvent({ type: 'error', message: result.left });
          continue;
        }
        const text = result.right.trim();
        if (!text) continue;
        deps.onEvent({ type: 'line', start: phrase.start, text });
        if (
          cloud &&
          cloud.consent === phrase.consent &&
          !cloud.notes.unsafeOffer(text)
        ) {
          const interrupt = disableSketch();
          deps.onEvent({
            type: 'sketchError',
            message:
              'Sketch backlog full. Sketches paused; transcription continues.',
          });
          yield* interrupt;
        }
      }
    }),
  );

  // A discard racing a drain intentionally interrupts the local worker; other failures surface.
  const drain = Fiber.await(decoder).pipe(
    Effect.flatMap((exit) =>
      Exit.isFailure(exit) && !Cause.isInterruptedOnly(exit.cause)
        ? Effect.failCause(exit.cause)
        : Effect.void,
    ),
  );
  let stopping: Promise<void> | undefined;
  let discarding: Promise<void> | undefined;

  return {
    async push(pcm, start, shareable = true) {
      if (!accepting) throw new Error('Recording session is closed.');
      if (
        outstanding >= MAX_PENDING_PHRASES ||
        !audio.unsafeOffer({
          pcm: pcm.slice(),
          start,
          consent: shareable ? cloud?.consent : undefined,
        })
      ) {
        throw new Error(
          `Local decoding backlog full (${MAX_PENDING_PHRASES} phrases). Phrase not accepted.`,
        );
      }
      outstanding++;
    },
    stop() {
      if (discarding) return discarding;
      if (!stopping) {
        accepting = false;
        const interrupt = disableSketch();
        audio.unsafeOffer(null);
        stopping = Effect.runPromise(Effect.zipRight(interrupt, drain));
      }
      return stopping;
    },
    discard() {
      if (!discarding) {
        discarded = true;
        accepting = false;
        const interrupt = disableSketch();
        discarding = Effect.runPromise(
          Effect.gen(function* () {
            yield* Queue.takeAll(audio);
            yield* Fiber.interrupt(decoder);
            yield* interrupt;
          }),
        );
      }
      return discarding;
    },
    async setSketch(enabled) {
      if (!accepting) return;
      if (!enabled) await Effect.runPromise(disableSketch());
      else if (!cloud) enableSketch();
    },
  };
}

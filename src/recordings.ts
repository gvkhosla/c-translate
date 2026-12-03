import { Deferred, Effect, Exit, Scope } from 'effect';
import { failure, type StudioError } from './domain.js';
import { createSession, type SessionDeps, type Session } from './session.js';

type Slot = {
  scope: Scope.CloseableScope;
  ready: Deferred.Deferred<Session, StudioError>;
};
/** The desktop can own at most one recording. Closing its scope reaps both fibers and processes. */
export const makeRecordings = (
  acquire: Effect.Effect<SessionDeps, StudioError, Scope.Scope>,
) =>
  Effect.gen(function* () {
    let slot: Slot | undefined;
    const close = (own: Slot) =>
      Effect.gen(function* () {
        if (slot === own) slot = undefined;
        yield* Scope.close(own.scope, Exit.void);
      });
    const discard = Effect.suspend(() => (slot ? close(slot) : Effect.void));
    yield* Effect.addFinalizer(() => discard);
    const start = Effect.gen(function* () {
      if (slot)
        return yield* Effect.fail(
          failure('recording', 'A recording is already in progress.'),
        );
      const own = {
        scope: yield* Scope.make(),
        ready: yield* Deferred.make<Session, StudioError>(),
      };
      slot = own;
      // The setup fiber belongs to this recording, not to the start IPC invocation.
      const setup = acquire.pipe(
        Effect.flatMap(createSession),
        Scope.extend(own.scope),
        Effect.intoDeferred(own.ready),
      );
      yield* Effect.forkIn(setup, own.scope);
      yield* Deferred.await(own.ready).pipe(Effect.onError(() => close(own)));
    });
    const current = Effect.suspend(() =>
      slot
        ? Deferred.await(slot.ready)
        : Effect.fail(failure('recording', 'Recording session is closed.')),
    );
    const stop = Effect.suspend(() => {
      const own = slot;
      return own
        ? Deferred.await(own.ready).pipe(
            Effect.flatMap((s) => s.stop),
            Effect.ensuring(close(own)),
          )
        : Effect.void;
    });
    return {
      start,
      stop,
      discard,
      get active() {
        return !!slot;
      },
      push: (pcm: Int16Array, time: number, share: boolean) =>
        Effect.flatMap(current, (s) => s.push(pcm, time, share)),
      setSketch: (on: boolean) =>
        Effect.flatMap(current, (s) => s.setSketch(on)),
    };
  });

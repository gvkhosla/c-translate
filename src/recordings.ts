import { Deferred, Effect, Exit, Ref, Scope } from 'effect';
import { failure, type StudioError } from './domain.js';
import { createSession, type SessionDeps, type Session } from './session.js';
type Slot = {
  scope: Scope.CloseableScope;
  ready: Deferred.Deferred<Session, StudioError>;
};

/** A successful reservation owns exactly one scope, including the model warmup interval. */
export const makeRecordings = (
  acquire: Effect.Effect<SessionDeps, StudioError, Scope.Scope>,
) =>
  Effect.gen(function* () {
    const slot = yield* Ref.make<Slot | null>(null);
    const close = (own: Slot) =>
      Scope.close(own.scope, Exit.void).pipe(
        Effect.ensuring(Ref.update(slot, (s) => (s === own ? null : s))),
      );
    const discard = Ref.get(slot).pipe(
      Effect.flatMap((s) => (s ? close(s) : Effect.void)),
    );
    yield* Effect.addFinalizer(() => discard);
    const start = Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const own = {
          scope: yield* Scope.make(),
          ready: yield* Deferred.make<Session, StudioError>(),
        };
        const reserved = yield* Ref.modify(slot, (s) =>
          s ? [false, s] : [true, own],
        );
        if (!reserved)
          return yield* Effect.fail(
            failure('recording', 'A recording is already in progress.'),
          );
        yield* Scope.addFinalizer(
          own.scope,
          Deferred.fail(
            own.ready,
            failure('recording', 'Recording was discarded.'),
          ),
        );
        const setup = acquire.pipe(
          Effect.flatMap(createSession),
          Scope.extend(own.scope),
          Effect.intoDeferred(own.ready),
          Effect.interruptible,
        );
        yield* Effect.forkIn(setup, own.scope);
        yield* restore(Deferred.await(own.ready)).pipe(
          Effect.onError(() => close(own)),
        );
      }),
    );
    const current = Ref.get(slot).pipe(
      Effect.flatMap((s) =>
        s
          ? Deferred.await(s.ready)
          : Effect.fail(failure('recording', 'Recording session is closed.')),
      ),
    );
    const stop = Ref.get(slot).pipe(
      Effect.flatMap((own) =>
        own
          ? Deferred.await(own.ready).pipe(
              Effect.flatMap((s) => s.stop),
              Effect.ensuring(close(own)),
            )
          : Effect.void,
      ),
    );
    return {
      start,
      stop,
      discard,
      active: Ref.get(slot).pipe(Effect.map(Boolean)),
      push: (pcm: Int16Array, time: number, share: boolean) =>
        Effect.flatMap(current, (s) => s.push(pcm, time, share)),
      setSketch: (on: boolean) =>
        Effect.flatMap(current, (s) => s.setSketch(on)),
    };
  });

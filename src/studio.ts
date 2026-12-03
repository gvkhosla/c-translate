import { CommandExecutor } from '@effect/platform/CommandExecutor';
import { FileSystem } from '@effect/platform/FileSystem';
import { Context, Effect, Ref, type Scope } from 'effect';
import { failure, type StudioError } from './domain.js';
import { makeRecordings } from './recordings.js';
import type { SessionDeps } from './session.js';
import { makeSketch } from './sketch.js';
import type { StudioSettings } from './studio-settings.js';

export const makeStudio = (
  settings: StudioSettings,
  openWorker: (
    path: string,
  ) => Effect.Effect<
    Pick<SessionDeps, 'decode'>,
    StudioError,
    CommandExecutor | Scope.Scope
  >,
  send: SessionDeps['onEvent'],
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem;
    // Do not provide the studio's Scope to a worker owned by a recording.
    const services = Context.make(FileSystem, fs).pipe(
      Context.add(CommandExecutor, yield* CommandExecutor),
    );
    const dirty = yield* Ref.make(false);
    const { provider } = settings;
    const recordings = yield* makeRecordings(
      Effect.gen(function* () {
        const path = yield* settings.modelPath;
        if (!path)
          return yield* Effect.fail(
            failure('model', 'Choose a local Whisper model first.'),
          );
        const worker = yield* openWorker(path);
        return {
          decode: worker.decode,
          sketch: (notes, prior, recent) =>
            provider
              ? makeSketch(provider, notes, prior, recent).pipe(
                  Effect.provide(services),
                )
              : Effect.fail(failure('sketch', 'Sketch provider unavailable.')),
          onEvent: (event) =>
            event.type === 'line'
              ? Ref.set(dirty, true).pipe(Effect.zipRight(send(event)))
              : send(event),
        } satisfies SessionDeps;
      }).pipe(Effect.provide(services)),
    );

    // Reserve before opening a dialog or warming a model; competing IPC calls never queue.
    type Operation = 'starting' | 'selecting';
    const operation = yield* Ref.make<Operation | null>(null);
    const reserve = (next: Operation) =>
      Ref.modify(operation, (current) => [current, current ?? next]).pipe(
        Effect.flatMap((current) =>
          !current
            ? Effect.void
            : Effect.fail(
                next === 'selecting'
                  ? selectionBusy()
                  : current === 'starting'
                    ? failure(
                        'recording',
                        'A recording is already in progress.',
                      )
                    : failure('model', 'Model setup in progress.'),
              ),
        ),
      );
    const during = <A, E, R>(next: Operation, action: Effect.Effect<A, E, R>) =>
      Effect.acquireUseRelease(
        reserve(next),
        () => action,
        () => Ref.set(operation, null),
      );
    return {
      config: settings.config,
      chooseModel: <E, R>(pick: Effect.Effect<string, E, R>) =>
        during(
          'selecting',
          Effect.gen(function* () {
            if (yield* recordings.active)
              return yield* Effect.fail(selectionBusy());
            const path = yield* pick;
            if (path) yield* settings.remember(path);
          }),
        ),
      start: during('starting', recordings.start),
      push: (pcm: unknown, start: unknown, shareable: unknown) =>
        pcm instanceof Int16Array &&
        pcm.length > 0 &&
        pcm.length <= 320000 &&
        typeof start === 'number' &&
        Number.isFinite(start) &&
        start >= 0
          ? recordings.push(pcm, start, shareable === true)
          : Effect.fail(failure('recording', 'Invalid audio segment.')),
      setSketch: (on: unknown) =>
        typeof on === 'boolean' && (!on || provider)
          ? recordings.setSketch(on)
          : Effect.fail(
              failure(
                'sketch',
                'Install and sign in to a supported sketch CLI first.',
              ),
            ),
      stop: recordings.stop,
      discard: recordings.discard.pipe(Effect.zipRight(Ref.set(dirty, false))),
      confirmClose: Effect.zipWith(
        recordings.active,
        Ref.get(dirty),
        (active, unsaved) => active || unsaved,
      ),
      exportText: <E, R>(
        text: unknown,
        destination: Effect.Effect<string | undefined, E, R>,
      ) =>
        Effect.gen(function* () {
          if (typeof text !== 'string' || text.length > 16_000_000)
            return yield* Effect.fail(failure('export', 'Invalid export.'));
          const path = yield* destination;
          if (!path) return false;
          yield* fs.writeFileString(path, text, { mode: 0o600 });
          yield* Ref.set(dirty, false);
          return true;
        }),
    };
  });
const selectionBusy = () =>
  failure('model', 'Finish the current operation before choosing a model.');

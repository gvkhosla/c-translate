import { Data, Effect, Schema } from 'effect';

export const SketchCard = Schema.Struct({
  read: Schema.String,
  steps: Schema.Array(Schema.String).pipe(
    Schema.minItems(1),
    Schema.maxItems(6),
  ),
  check: Schema.String,
});
export type Card = typeof SketchCard.Type;
export const parseSketch = Schema.decodeUnknown(
  Schema.parseJson(Schema.NullOr(SketchCard)),
);
export class StudioError extends Data.TaggedError('StudioError')<{
  operation: string;
  message: string;
}> {}
export const failure = (operation: string, message: string) =>
  new StudioError({ operation, message });
/** Adapter for a platform API; cancellation comes from its calling fiber. */
export const io = <A>(
  operation: string,
  fn: (signal: AbortSignal) => PromiseLike<A>,
) =>
  Effect.tryPromise({
    try: fn,
    catch: (cause) =>
      failure(
        operation,
        cause instanceof Error ? cause.message : String(cause),
      ),
  });

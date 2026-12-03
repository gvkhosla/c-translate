import { Data, Effect, Schema } from 'effect';

const shortText = (limit: number) =>
  Schema.Trim.pipe(Schema.minLength(1), Schema.maxLength(limit));
const consequence = shortText(160);
const comparisonKey = (text: string) => text.toLowerCase().replace(/\s+/g, ' ');
const fork = Schema.Struct({
  term: shortText(80),
  alternatives: Schema.Tuple(consequence, consequence).pipe(
    Schema.filter(([a, b]) => comparisonKey(a) !== comparisonKey(b)),
  ),
});

// Only interpretation fields are decoded from provider output.
export const SketchCard = Schema.Struct({
  read: shortText(320),
  steps: Schema.Array(shortText(160)).pipe(Schema.minItems(1), Schema.maxItems(6)),
  check: Schema.Trim.pipe(Schema.maxLength(240)),
  fork: Schema.optional(fork),
}).pipe(
  Schema.filter(card => !card.fork || /[\p{L}\p{N}].*[?？؟]$/su.test(card.check)),
);
export type Card = typeof SketchCard.Type & { readonly source?: string };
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

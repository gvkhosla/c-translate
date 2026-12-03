// Subscription-backed behavioral check. No file, stdin, recording, or arbitrary prompt inputs.
import { Console, Effect } from 'effect';
import type { Card } from '../src/domain.js';
import { DesktopPlatform } from '../src/platform.js';
import { makeSketch } from '../src/sketch.js';
import { runMain } from './cli.js';

// Inspect only the public result; never restore fields stripped by the production decoder.
type ObservedCard = Card & {
  readonly fork?: {
    readonly term: string;
    readonly alternatives: readonly [string, string];
  };
  readonly source?: string;
};
type Result = ObservedCard | null;

const release = 'After check-in, release the book. At one library branch release means putting it on the open shelf for walk-ins. At another it means holding it for the next reader on the waiting list. We need one workflow.';
const clarify = 'For our workflow, reserve it for the next reader on the waiting list. They get a pickup hold.';
const packing = 'In the packing room, first weigh the sealed parcel, then print its shipping label.';
const filler = 'Mm-hm. Thanks.';

// Anchor checks to the stated destinations, not identical wording or any question mark.
const openShelf = /walk[ -]?ins?|(?:open|public|general|regular|browsing) shel(?:f|ves)|reshelv|general (?:circulation|availability)|(?:public|open) (?:access|circulation)|(?:any|all) (?:patron|reader)|anyone/i;
const waitingReader = /wait(?:ing)?[ -]?list|queue|next (?:in line|reader|patron|borrower)|reservation holder/i;
function twoDestinations(card: Result) {
  const fork = card?.fork;
  if (!fork || !/\breleas(?:e|ed|ing)\b/i.test(fork.term) || fork.alternatives.length !== 2) return false;
  const [a, b] = fork.alternatives;
  const shelfOnly = (text: string) => openShelf.test(text) && !waitingReader.test(text);
  const holdOnly = (text: string) => waitingReader.test(text) && !openShelf.test(text);
  return (shelfOnly(a) && holdOnly(b)) || (holdOnly(a) && shelfOnly(b));
}
function resolvedHold(card: Result) {
  if (!card || card.fork) return false;
  const steps = card.steps.join(' ');
  // Repeating the original two choices as a question isn't a resolution.
  const unresolved = openShelf.test(card.check) && waitingReader.test(card.check);
  return !unresolved && waitingReader.test([card.read, steps].join(' ')) &&
    /hold|reserv|set aside|pickup|pick[ -]up|offer|allocat/i.test(steps);
}
function packingFlow(card: Result) {
  return !!card && !card.fork && /weigh.*(?:label|waybill)/i.test(card.steps.join(' '));
}

runMain(
  Effect.gen(function* () {
    const [flag, provider, ...extra] = process.argv.slice(2);
    if (flag !== '--live' || (provider !== 'codex' && provider !== 'claude') || extra.length) {
      return yield* Effect.fail(new Error('No requests sent. To send four fictional phrases via your signed-in subscription CLI: npx tsx scripts/check-alignment.ts --live codex|claude'));
    }
    const failures: string[] = [];
    const check = (
      name: string, speech: string, prior: Result,
      expected: string, accepts: (card: Result) => boolean,
    ) => Effect.gen(function* () {
      const answer = yield* Effect.either(makeSketch(provider, speech, prior));
      const passed = answer._tag === 'Right' && accepts(answer.right);
      if (!passed) failures.push(name);
      const observation = answer._tag === 'Right'
        ? { observed: answer.right }
        : { providerError: answer.left.message };
      yield* Console.log(JSON.stringify({ provider, name, speech, expected, ...observation, passed }));
      return answer._tag === 'Right' ? answer.right : null;
    });

    const first = yield* check('library/release', release, null,
      'release forks into open circulation vs a waitlist hold', twoDestinations);
    yield* check('library/clarification', clarify, first,
      'updated card selects a waitlist hold, no fork', resolvedHold);
    const packed = yield* check('packing/flow', packing, null,
      'weigh then label, no fork', packingFlow);
    yield* check('packing/filler', filler, packed,
      'null (no update) or preserved packing flow, no fork',
      card => card === null || (packed !== null && packingFlow(card)));
    if (failures.length) return yield* Effect.fail(new Error(`Alignment check failed: ${failures.join(', ')}`));
  }).pipe(Effect.provide(DesktopPlatform)),
);

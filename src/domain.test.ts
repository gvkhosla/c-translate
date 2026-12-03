import { Effect } from 'effect';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseSketch } from './domain.js';

const fork = { term: 'archive', alternatives: ['Hide from search', 'Delete the file'] };
const card = { read: 'Archive a file.', steps: ['Archive file'], check: 'Is the file deleted?', fork };
const decode = (value: unknown) => Effect.runPromise(parseSketch(JSON.stringify(value)));

test('parseSketch decodes interpretation fields but not provider-supplied source', async () => {
  assert.deepEqual(await decode({ ...card, source: 'not speech' }), card);
  const simple = { read: 'Keep the file.', steps: ['Hide from search'], check: '' };
  assert.deepEqual(await decode(simple), simple);
});

test('parseSketch requires two distinct bounded outcomes and a question for an ambiguity', async () => {
  for (const invalid of [
    { fork: { ...fork, term: '  ' } },
    { fork: { ...fork, term: 'x'.repeat(81) } },
    ...[
      ['Hide'], ['Hide', 'Delete', 'Lock'], ['Hide', '   '], ['Hide', 'x'.repeat(161)],
      ['Hide from search', '  HIDE  from search '],
    ].map(alternatives => ({ fork: { ...fork, alternatives } })),
    { check: '' }, { check: '?' }, { check: 'The file is deleted.' },
    { check: 'x'.repeat(240) + '?' }, { read: 'x'.repeat(321) },
    { steps: ['x'.repeat(161)] }, { steps: Array(7).fill('Step') },
  ]) {
    await assert.rejects(decode({ ...card, ...invalid }), JSON.stringify(invalid));
  }
});

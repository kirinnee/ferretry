import { expect, test } from 'bun:test';
import type { TaskId } from '../../../contract/index.ts';
import { seenSentence } from '../../../daemon/lib/work/seen-words.ts';

const F3 = 'F3' as TaskId;

test('no item shows it: the answer says so, with the line and the commands that put it up', () => {
  const said = seenSentence(F3, 'nowhere');
  expect(said).toStartWith('The owner does NOT see it yet: no open item of yours names &F3.');
  for (const part of ['links: {tasks: [F3]}', 'fy agenda put <id> --file f', 'fy agenda add --file f'])
    expect(said).toContain(part);
});

test('the item asks "Build it" of its own beside it: its ferret is told, and what to write', () => {
  const said = seenSentence(F3, { item: 'A12', alsoAsks: 'Build it' });
  expect(said).toStartWith(
    'The owner sees it now, with Approve, on the item ^A12, and that item asks "Build it" of its own beside it.',
  );
  expect(said).toContain('`type: got-it`, without options');
});

test('an item shows it, or it stands alone: raise no second question', () => {
  expect(seenSentence(F3, { item: 'A12' })).toBe(
    'The owner sees it now, with Approve, on the item ^A12: raise no second question about it.',
  );
  expect(seenSentence(F3, undefined)).toBe('Raise no second question about it.');
});

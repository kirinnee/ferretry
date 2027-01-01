import { expect, test } from 'bun:test';
import { loneSentence, namesTask } from '../../../../daemon/lib/topics/lone-yes.ts';

test('an item says which task it is about in its links, in a tab or in its words', () => {
  const item = (over: object) => ({ title: 'The search is slow', now: 'The cause is found.', ...over }) as never;
  expect(namesTask(item({ links: { tasks: ['F12'] } }))).toBe(true);
  expect(namesTask(item({ tabs: [{ id: 'plan', 'from-work': 'spec', task: 'F12' }] }))).toBe(true);
  expect(namesTask(item({ now: 'The plan of &F12 is written.' }))).toBe(true);
  for (const over of [{}, { links: { tasks: [] } }, { now: 'F12 without its sign, Q&A and R&D.' }])
    expect(namesTask(item(over))).toBe(false);
});

test('the sentence says what waits and the one line to add', () => {
  expect(loneSentence({ kind: 'spec', thing: 'F12' })).toBe(
    'The plan of &F12 has no yes yet and stands on no item of yours. If this item is about it, name the task and the yes stands here: links: {tasks: [F12]}',
  );
  expect(loneSentence({ kind: 'design', thing: 'F3' })).toStartWith('The design of &F3 has no yes yet');
});

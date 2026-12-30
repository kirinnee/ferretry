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

test('the sentence says what waits, the one line to add, and the way on for an item about something else', () => {
  expect(loneSentence({ kind: 'spec', thing: 'F12' })).toBe(
    "The plan of &F12 waits for the owner's yes and stands on no item of yours. Is this item about it? Then name the task, and the yes stands on this item: links: {tasks: [F12]}. Else send the same item once more and it goes through",
  );
  expect(loneSentence({ kind: 'design', thing: 'F3' })).toStartWith('The design of &F3 waits');
});

import { expect, test } from 'bun:test';
import { speakerOf } from '../../../../daemon/delivery/lib/told-speaker.ts';

test('an answer is the owner’s, also one a part hands on; a sentence Ferretry worded is that part’s', () => {
  expect(speakerOf('deliver:12', 'The owner answered: paint it')).toBe('Asks');
  expect(speakerOf('tell:board:1', 'The owner approved the design of &F1 (version 2). Go on.')).toBe('Asks');
  expect(
    speakerOf('tell:git-accounts:gh-ask-4', 'The person said no to your question ^A4 about it. They said: “later”'),
  ).toBe('Asks');
  expect(speakerOf('tell:board:1', 'Your task &F1 has a part free.')).toBe('Board');
  expect(speakerOf('tell:git-accounts:merged:1', 'It is merged.')).toBe('Git accounts');
  expect(speakerOf('tell:asks:closing-3', 'The owner closed the topic Garden.')).toBe('Agenda');
  expect(speakerOf('tell:kernel:3', '[ferretry] The right ended.')).toBe('Settings');
});

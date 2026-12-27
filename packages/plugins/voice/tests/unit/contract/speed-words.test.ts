import { expect, test } from 'bun:test';
import { speedAsked } from '../../../contract/index.ts';

test('a turn that is only a wish about the speed is one', () => {
  for (const said of [
    'Faster.',
    'faster please',
    'Speak faster!',
    'Can you talk a bit faster?',
    'Okay, go much faster',
  ])
    expect(speedAsked(said)).toBe('faster');
  for (const said of ['Slower.', 'Please speak a little slower.', 'uh slower']) expect(speedAsked(said)).toBe('slower');
  for (const said of ['Normal speed.', 'Back to normal speed, please.', 'Speak at normal speed'])
    expect(speedAsked(said)).toBe('normal');
});

test('anything more is a message for the ferret', () => {
  for (const said of [
    'Make the build faster.',
    'Faster tests please',
    'It should be faster',
    'normal',
    'Is it slower now?',
    'faster slower',
    '',
    '...',
  ])
    expect(speedAsked(said)).toBeUndefined();
});

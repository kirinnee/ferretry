import { expect, test } from 'bun:test';
import { speedAsked } from '../../../contract/index.ts';

test('a turn that is only a wish about the speed is one', () => {
  for (const over of [true, false]) {
    for (const said of ['Speak faster!', 'Can you talk a bit faster?', 'Okay, read much faster'])
      expect(speedAsked(said, over)).toBe('faster');
    expect(speedAsked('Please speak a little slower.', over)).toBe('slower');
    for (const said of ['Back to normal speed, please.', 'Speak at normal speed', 'Talk normal speed'])
      expect(speedAsked(said, over)).toBe('normal');
  }
});

test('the bare word is a wish over the reply only: after it, it may be the answer to a question', () => {
  for (const [said, step] of [
    ['Faster.', 'faster'],
    ['a bit faster please', 'faster'],
    ['Slower.', 'slower'],
    ['uh slower', 'slower'],
    ['Normal speed.', 'normal'],
    ['At normal speed, please', 'normal'],
  ] as const) {
    expect(speedAsked(said, true)).toBe(step);
    expect(speedAsked(said, false)).toBeUndefined();
  }
});

test('anything more is a message for the ferret', () => {
  for (const said of [
    'Make the build faster.',
    'Faster tests please',
    'It should be faster',
    'normal',
    'Is it slower now?',
    'faster slower',
    'Go faster.',
    'Okay, go much faster',
    '',
    '...',
  ])
    for (const over of [true, false]) expect(speedAsked(said, over), said).toBeUndefined();
});

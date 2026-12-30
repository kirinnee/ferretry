import { expect, test } from 'bun:test';
import { questionBackLine } from '../../../../contract/v2/index.ts';
import { toldBeside } from '../../../../daemon/lib/topics/standing-items.ts';

const standing = [{ id: 9, ferret: 'f-mara', heard: 1, v: 1, done: false, tells: false }];
const there = { id: 7, ferret: 'f-theo', name: 'Theo', asks: true };
const said = `Which door is older?\n${questionBackLine('^A7')}`;

const textOf = (what: 'back' | 'answered'): string => {
  const [message] = toldBeside(standing, there, { what, text: said, sendId: 's1', at: '2026-12-30T10:00:00.000Z' });
  return (JSON.parse(message?.payload ?? '{}') as { text: string }).text;
};

test('the other ferret is told what the owner asked back, and not how to answer it: that is for the ferret of the item', () => {
  const told = textOf('back');
  expect(told).toContain('It is for Theo to answer');
  expect(told).toContain('Which door is older?');
  expect(told).not.toContain('fy agenda reply');
});

test('the words of any other kind of act go on as they were written', () => {
  expect(textOf('answered')).toContain('fy agenda reply');
});

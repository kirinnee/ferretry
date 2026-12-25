import { expect, test } from 'bun:test';
import { moneyKeptSentence, moneyNearSentence, moneyStopSentence, reservesFit } from '../../contract/money-words.ts';

test('one more reserve fits or not: one answer in cents, and exactly full does not fit', () => {
  expect([2.69, 2.7, 2.71].map(used => reservesFit(used, 3))).toEqual([true, false, false]);
  expect([2.39, 2.4].map(used => reservesFit(used, 3, 2))).toEqual([true, false]);
  expect(reservesFit(0.1 + 0.2, 0.33), 'floating point says 0.30000000000000004').toBe(false);
});

test('d3: "too little is left" only when not even one reserve fits; money kept for other ferrets says that instead', () => {
  expect(moneyStopSentence('run', 2.8, 3)).toBe(
    'Used $2.80 of $3.00. The $0.20 left is too little to start the next ferret.',
  );
  expect(moneyStopSentence('project-day', 1, 40, undefined, true)).toBe(
    'This project used $1.00 of $40.00 today. The rest is set aside for ferrets that have already started. When they are done, press Go on here.',
  );
  expect(moneyStopSentence('project-day', 1, 40, undefined, true)).not.toContain('Too little');
  expect(moneyStopSentence('run', 3.1, 3, 'spec')).toContain('3.10');
});

test('w10: the stop sentence agrees with reservesFit in cents (3 - 2.7 is 0.2999… in floating point; exactly full is "too little")', () => {
  expect(moneyStopSentence('run', 2.69, 3)).toBe(moneyKeptSentence('run', 2.69, 3, { own: true, next: 'card' }));
  expect(moneyStopSentence('run', 2.5, 3)).toBe(moneyKeptSentence('run', 2.5, 3, { own: true, next: 'card' }));
  expect(moneyStopSentence('run', 2.7, 3)).toBe(moneyNearSentence('run', 2.7, 3));
  expect(moneyStopSentence('run', 2.71, 3)).toBe(moneyNearSentence('run', 2.71, 3));
});

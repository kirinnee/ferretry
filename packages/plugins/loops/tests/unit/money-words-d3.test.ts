import { expect, test } from 'bun:test';
import { moneyKeptSentence, moneyNearSentence, moneyStopSentence } from '../../contract/money-words.ts';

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

test('w10: exactly one reserve left still fits, in cents (3 - 2.7 is 0.2999… in floating point and must not read as "too little")', () => {
  expect(moneyStopSentence('run', 2.7, 3)).toBe(moneyKeptSentence('run', 2.7, 3, { own: true, next: 'card' }));
  expect(moneyStopSentence('run', 2.7, 3)).not.toContain('too little');
  expect(moneyStopSentence('run', 2.5, 3)).toBe(moneyKeptSentence('run', 2.5, 3, { own: true, next: 'card' }));
  // one cent less than a reserve is too little
  expect(moneyStopSentence('run', 2.71, 3)).toBe(moneyNearSentence('run', 2.71, 3));
});

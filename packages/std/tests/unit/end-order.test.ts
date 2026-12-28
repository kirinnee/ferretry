import { expect, test } from 'bun:test';
import { END_ORDER } from '../../src/index.ts';

test('the daemon is ended last: helper, a person’s terminal, ferrets and speech all go before it, in that order from the end', () => {
  const { daemon, helper, person, ferret, voice } = END_ORDER;
  expect([daemon, helper, person, ferret, voice]).toEqual(
    [daemon, helper, person, ferret, voice].toSorted((a, b) => a - b),
  );
  expect(new Set([daemon, helper, person, ferret, voice]).size).toBe(5);
  // The kernel takes at most 1000, and a user's own systemd manager allows nothing below 100.
  expect(voice).toBe(1000);
  expect(daemon).toBe(100);
});

test('a small ferret still goes before a daemon that holds two thirds of the computer', () => {
  // The kernel's score: what is held, in thousandths of the memory, plus the number.
  const score = (share: number, number: number): number => share * 1000 + number;
  expect(score(0.02, END_ORDER.ferret)).toBeGreaterThan(score(0.67, END_ORDER.daemon));
});

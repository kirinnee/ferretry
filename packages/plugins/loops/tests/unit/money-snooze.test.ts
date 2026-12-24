import { expect, test } from 'bun:test';
import { moneySnoozeAt } from '../../app/lib/money-snooze.ts';

const local = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
test('Leave stopped: yesterday’s day stop pressed at 1 AM returns today at 9 AM', () => {
  expect(moneySnoozeAt(local(25, 1), local(25, 0))).toBe(local(25, 9));
});
test('Leave stopped: today’s day stop pressed at 11:50 PM returns tomorrow at 9 AM', () => {
  expect(moneySnoozeAt(local(24, 23, 50), local(25, 0))).toBe(local(25, 9));
});
test('Leave stopped: a fresh day stop at 1 AM still waits for the next day turn then 9 AM', () => {
  expect(moneySnoozeAt(local(25, 1, 10), local(26, 0))).toBe(local(26, 9));
});
test('Leave stopped: a run limit pressed at 8 AM returns at today’s 9 AM', () => {
  expect(moneySnoozeAt(local(25, 8))).toBe(local(25, 9));
});
test('Leave stopped: another zone’s day turn is followed by the device’s 9 AM, never an earlier one', () => {
  expect(moneySnoozeAt(local(25, 1), local(25, 16))).toBe(local(26, 9));
});

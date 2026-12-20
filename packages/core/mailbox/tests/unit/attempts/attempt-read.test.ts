import { expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { attemptRead } from '../../../daemon/lib/attempts/attempt-read.ts';

test('a prompt launch observation cancels its deadline and retains the exact value', async () => {
  const clock = fixedClock();
  expect(await attemptRead(async () => 'invented-process', clock)).toBe('invented-process');
  expect(clock.pending()).toBe(0);
});

test('a hung observation supplies no fact at one second and a late answer cannot change it', async () => {
  const clock = fixedClock();
  let answer!: (value: string) => void;
  const value = attemptRead(
    async () =>
      await new Promise<string>(resolve => {
        answer = resolve;
      }),
    clock,
  );
  await clock.advance(1000);
  expect(await value).toBeUndefined();
  answer('invented-late-process');
  expect(await value).toBeUndefined();
  expect(clock.pending()).toBe(0);
});

test('a failed observation or timer supplies no fact, including a synchronous timer callback', async () => {
  expect(
    await attemptRead(async () => {
      throw new Error('invented read failure');
    }, fixedClock()),
  ).toBeUndefined();
  expect(
    await attemptRead(async () => 'invented-process', {
      after: () => {
        throw new Error('invented clock failure');
      },
    }),
  ).toBeUndefined();
  let cancelled = false;
  expect(
    await attemptRead(async () => 'invented-process', {
      after: (_ms, done) => {
        done();
        return () => {
          cancelled = true;
        };
      },
    }),
  ).toBeUndefined();
  expect(cancelled).toBe(true);
});

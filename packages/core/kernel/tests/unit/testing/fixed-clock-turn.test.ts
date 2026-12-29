/**
 * The test host's driven clock and the daemon's "give the event loop a turn" (`clock.sleep(0)`, bs-M): a zero sleep is a
 * turn, not a wait on time, so it ends by itself; every other sleep still waits for `advance`.
 */
import { describe, expect, test } from 'bun:test';
import { milliseconds } from '@ferretry/std';
import { fixedClock } from '../../../testing/clock.ts';

/** Whether `promise` settles within `ms` of real time. */
const settlesWithin = async (promise: Promise<unknown>, ms: number): Promise<boolean> =>
  await Promise.race([promise.then(() => true), new Promise<boolean>(resolve => setTimeout(() => resolve(false), ms))]);

describe('fixedClock sleep', () => {
  test('a zero sleep ends on one real turn, with no advance', async () => {
    const clock = fixedClock();

    expect(await settlesWithin(clock.sleep(milliseconds(0)), 1000)).toBe(true);
    expect(clock.pending()).toBe(0);
  });

  test('a zero sleep also ends on an advance, as a test that winds the clock until a job settles expects', async () => {
    const clock = fixedClock();
    let ended = false;
    void clock.sleep(milliseconds(0)).then(() => {
      ended = true;
    });

    await clock.advance(0);
    await Promise.resolve();

    expect(ended).toBe(true);
    expect(clock.pending()).toBe(0);
  });

  test('a sleep of any length still waits for time to be moved', async () => {
    const clock = fixedClock();
    const sleeping = clock.sleep(milliseconds(5));

    expect(await settlesWithin(sleeping, 50)).toBe(false);
    await clock.advance(5);
    expect(await settlesWithin(sleeping, 50)).toBe(true);
  });

  test('an aborted zero sleep rejects with the reason and never resolves after it', async () => {
    const clock = fixedClock();
    const stop = new AbortController();
    const sleeping = clock.sleep(milliseconds(0), stop.signal);
    stop.abort(new Error('stopped'));

    await expect(sleeping).rejects.toThrow('stopped');
    expect(clock.pending()).toBe(0);
  });
});

describe('fixedClock after', () => {
  test('after(0) fires on the next loop turn with no advance', async () => {
    const clock = fixedClock();
    let fired = 0;
    clock.after(milliseconds(0), () => fired++);

    expect(fired).toBe(0);
    await new Promise(resolve => setImmediate(resolve));
    expect(fired).toBe(1);
    expect(clock.pending()).toBe(0);
  });

  test('a negative delay is also a turn, not a wait', async () => {
    const clock = fixedClock();
    let fired = 0;
    clock.after(milliseconds(-5), () => fired++);

    await new Promise(resolve => setImmediate(resolve));
    expect(fired).toBe(1);
  });

  test('after(0) fires once even when advance runs first and the turn comes after', async () => {
    const clock = fixedClock();
    let fired = 0;
    clock.after(milliseconds(0), () => fired++);

    await clock.advance(0);
    expect(fired).toBe(1);
    await new Promise(resolve => setImmediate(resolve));
    await clock.advance(10);
    expect(fired).toBe(1);
    expect(clock.pending()).toBe(0);
  });

  test('after(0) fires once when the turn comes first and advance runs after', async () => {
    const clock = fixedClock();
    let fired = 0;
    clock.after(milliseconds(0), () => fired++);

    await new Promise(resolve => setImmediate(resolve));
    await clock.advance(10);
    expect(fired).toBe(1);
  });

  test('cancelling before the turn stops it, for the turn and for advance', async () => {
    const clock = fixedClock();
    let fired = 0;
    const cancel = clock.after(milliseconds(0), () => fired++);
    cancel();

    expect(clock.pending()).toBe(0);
    await new Promise(resolve => setImmediate(resolve));
    await clock.advance(10);
    expect(fired).toBe(0);
  });

  test('after(1) still waits for advance', async () => {
    const clock = fixedClock();
    let fired = 0;
    clock.after(milliseconds(1), () => fired++);

    await new Promise(resolve => setImmediate(resolve));
    expect(fired).toBe(0);
    expect(clock.pending()).toBe(1);
    await clock.advance(1);
    expect(fired).toBe(1);
  });
});

test('an advance waits for `between` before every timer and at its end, and a clock without one goes on as before', async () => {
  const clock = fixedClock();
  const seen: string[] = [];
  clock.after(milliseconds(10), () => seen.push('first'));
  clock.after(milliseconds(20), () => seen.push('second'));
  clock.between = async () => {
    await new Promise<void>(resolve => void setImmediate(resolve));
    seen.push('between');
  };

  await clock.advance(30);

  expect(seen).toEqual(['between', 'first', 'between', 'second', 'between']);
});

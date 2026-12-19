/**
 * Round 1 of PR 2767 (the double board read). When the machine-read deadline fires, the request it bounded is ABORTED, so
 * a read the person was told failed stops delivering megabytes over a bad link (and is not paid for twice by the retry).
 */
import { describe, expect, test } from 'bun:test';
import { MachineDeadlineError, withDeadline } from '../../../src/client/machine-deadline.ts';

/** A schedule the test fires by hand. */
const manual = () => {
  let run: (() => void) | undefined;
  let cancelled = false;
  return {
    schedule: (fire: () => void) => {
      run = fire;
      return () => {
        cancelled = true;
      };
    },
    fire: () => run?.(),
    cancelled: () => cancelled,
  };
};

describe('withDeadline with the request it bounds', () => {
  test('aborts that request when the deadline fires (red on base: no such parameter, the request runs on)', async () => {
    const clock = manual();
    const request = new AbortController();
    const reading = new Promise<never>(() => undefined);
    const bounded = withDeadline(reading, 20_000, clock.schedule, request);
    expect(request.signal.aborted).toBe(false);
    clock.fire();
    await expect(bounded).rejects.toBeInstanceOf(MachineDeadlineError);
    expect(request.signal.aborted).toBe(true);
    expect(request.signal.reason).toBeInstanceOf(MachineDeadlineError);
  });

  test('a read that answers in time is never aborted, and its timer is cancelled', async () => {
    const clock = manual();
    const request = new AbortController();
    expect(await withDeadline(Promise.resolve('board'), 20_000, clock.schedule, request)).toBe('board');
    expect(clock.cancelled()).toBe(true);
    expect(request.signal.aborted).toBe(false);
  });

  test('a read that fails on its own is not aborted either, and a caller with no request behaves as before', async () => {
    const clock = manual();
    const request = new AbortController();
    await expect(withDeadline(Promise.reject(new Error('refused')), 20_000, clock.schedule, request)).rejects.toThrow(
      'refused',
    );
    expect(request.signal.aborted).toBe(false);
    const plain = manual();
    const bounded = withDeadline(new Promise<never>(() => undefined), 20_000, plain.schedule);
    plain.fire();
    await expect(bounded).rejects.toBeInstanceOf(MachineDeadlineError);
  });
});

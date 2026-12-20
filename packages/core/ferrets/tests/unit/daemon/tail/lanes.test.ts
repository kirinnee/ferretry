import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { createLanes, LANE_LIMITS, LANES, type LaneLimits } from '../../../../daemon/lib/tail/lanes.ts';

/** A task whose answer the test hands over by hand. */
const gate = <T>() => {
  let release!: (value: T) => void;
  const promise = new Promise<T>(resolve => (release = resolve));
  return { promise, release };
};

const small: LaneLimits = {
  ...LANE_LIMITS,
  send: { running: 1, waiting: 1, deadlineMs: 1_000 },
  stop: { running: 1, waiting: 1, deadlineMs: 500 },
};

describe('effect lanes', () => {
  test('there is one lane per kind of effect, each bounded', () => {
    expect([...LANES]).toEqual(['translate', 'send', 'stop', 'approval', 'mcp']);
    for (const lane of LANES) {
      const limit = LANE_LIMITS[lane];
      expect(limit.running).toBeGreaterThan(0);
      expect(limit.waiting).toBeGreaterThan(0);
      expect(limit.deadlineMs).toBeGreaterThan(0);
    }
  });

  test('a task runs and its answer comes back', async () => {
    const lanes = createLanes({ clock: fixedClock() });
    expect(await lanes.run('mcp', async () => 42)).toEqual({ ok: true, value: 42 });
  });

  test('a send that never returns does not delay stop', async () => {
    // Arrange
    const time = fixedClock();
    const lanes = createLanes({ clock: time, limits: small });
    const hung = gate<string>();
    void lanes.run('send', () => hung.promise);

    // Act
    const stopped = await lanes.run('stop', async () => 'stopped');

    // Assert
    expect(stopped).toEqual({ ok: true, value: 'stopped' });
    expect(lanes.depth('send')).toEqual({ running: 1, waiting: 0 });
    hung.release('late');
  });

  test('a full lane answers busy at once and never waits', async () => {
    const lanes = createLanes({ clock: fixedClock(), limits: small });
    const first = gate<number>();
    const running = lanes.run('send', () => first.promise);
    const waiting = lanes.run('send', async () => 2);
    expect(lanes.depth('send')).toEqual({ running: 1, waiting: 1 });

    expect(await lanes.run('send', async () => 3)).toEqual({ ok: false, error: { kind: 'busy', lane: 'send' } });

    first.release(1);
    expect(await running).toEqual({ ok: true, value: 1 });
    expect(await waiting).toEqual({ ok: true, value: 2 });
    expect(lanes.depth('send')).toEqual({ running: 0, waiting: 0 });
  });

  test('a deadline aborts and answers timeout while retaining the real work slot', async () => {
    const time = fixedClock();
    const lanes = createLanes({ clock: time, limits: small });
    let seen: AbortSignal | undefined;
    const hung = gate<number>();
    const slow = lanes.run('send', signal => {
      seen = signal;
      return hung.promise;
    });
    const next = lanes.run('send', async () => 'next');

    await time.advance(1_000);

    expect(await slow).toEqual({ ok: false, error: { kind: 'timeout', lane: 'send' } });
    expect(seen?.aborted).toBe(true);
    expect(await next).toEqual({ ok: false, error: { kind: 'timeout', lane: 'send', queued: true } });
    expect(lanes.depth('send')).toEqual({ running: 1, waiting: 0 });
    hung.release(0); // a late answer is ignored
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(lanes.depth('send')).toEqual({ running: 0, waiting: 0 });
  });

  test('a task that finishes in time cancels its deadline', async () => {
    const time = fixedClock();
    const lanes = createLanes({ clock: time });
    await lanes.run('approval', async () => 1);
    expect(time.pending()).toBe(0);
  });

  test('a task that throws answers failed with a safe diagnostic and the lane keeps going', async () => {
    const lanes = createLanes({ clock: fixedClock() });
    expect(
      await lanes.run('mcp', () => {
        throw new Error('boom');
      }),
    ).toEqual({ ok: false, error: { kind: 'failed', lane: 'mcp', message: 'the lane task failed' } });
    expect(
      await lanes.run('mcp', async () => {
        throw 'plain';
      }),
    ).toEqual({ ok: false, error: { kind: 'failed', lane: 'mcp', message: 'the lane task failed' } });
    expect(await lanes.run('mcp', async () => 'fine')).toEqual({ ok: true, value: 'fine' });
  });
});

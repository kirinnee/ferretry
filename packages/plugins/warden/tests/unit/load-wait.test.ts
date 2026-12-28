import { describe, expect, it } from 'bun:test';
import type { MachineHold } from '@ferretry/kernel/contract';
import { LOAD_WAIT_SAME_EPISODE_MS, LoadWaitTracker } from '../../daemon/lib/load-wait.ts';

const calm: MachineHold = { shedOptional: false, holdStarts: false, reason: 'healthy' };
const busy: MachineHold = { shedOptional: true, holdStarts: true, reason: 'load' };
const SECOND = 1000;

describe('LoadWaitTracker', () => {
  it('says nothing while the computer is calm, and nothing without a reading', () => {
    const tracker = new LoadWaitTracker();
    tracker.sync(calm, {}, 0);
    expect(tracker.read()).toBeUndefined();
    tracker.sync(undefined, undefined, SECOND);
    expect(tracker.read()).toBeUndefined();
  });
  it('remembers when it began and why, and goes when the hold goes', () => {
    const tracker = new LoadWaitTracker();
    tracker.sync(calm, {}, 0);
    tracker.sync(busy, { load: 3 }, 30 * SECOND);
    tracker.sync(busy, { load: 3 }, 60 * SECOND);
    expect(tracker.read()).toEqual({ since: 30 * SECOND, reason: 'load' });
    tracker.sync(calm, {}, 90 * SECOND);
    expect(tracker.read()).toBeUndefined();
  });
  it('a hold that hovers inside two minutes is the same wait; a longer calm starts a new one', () => {
    const tracker = new LoadWaitTracker();
    tracker.sync(calm, {}, 0);
    tracker.sync(busy, { load: 3 }, 30 * SECOND);
    tracker.sync(calm, {}, 60 * SECOND);
    tracker.sync(busy, { load: 3 }, 90 * SECOND);
    expect(tracker.read()?.since).toBe(30 * SECOND);
    const later = 90 * SECOND + LOAD_WAIT_SAME_EPISODE_MS + 30 * SECOND;
    tracker.sync(calm, {}, 90 * SECOND + 60 * SECOND);
    tracker.sync(calm, {}, later - SECOND);
    tracker.sync(busy, { load: 3 }, later);
    expect(tracker.read()?.since).toBe(later);
  });
  it('says when ONLY the processor is busy (the hold carries cpuOnly), and not otherwise', () => {
    const tracker = new LoadWaitTracker();
    tracker.sync(calm, {}, 0);
    tracker.sync({ ...busy, cpuOnly: true }, { load: 3 }, SECOND);
    expect(tracker.read()).toEqual({ since: SECOND, reason: 'load', cpuOnly: true });
    tracker.sync(busy, { load: 3 }, 2 * SECOND);
    expect(tracker.read()?.cpuOnly).toBeUndefined();
  });
  it('a stall, not the load average, is named a stall', () => {
    const tracker = new LoadWaitTracker();
    tracker.sync(calm, {}, 0);
    tracker.sync(busy, {}, SECOND);
    expect(tracker.read()?.reason).toBe('stall');
  });
  it('knows no hour when it first looked at a busy computer, and learns it only from a calm one it saw', () => {
    const tracker = new LoadWaitTracker();
    tracker.sync(busy, { load: 3 }, 0);
    expect(tracker.read()).toEqual({ reason: 'load' });
    tracker.sync(calm, {}, 30 * SECOND);
    tracker.sync(calm, {}, 300 * SECOND);
    tracker.sync(busy, { load: 3 }, 330 * SECOND);
    expect(tracker.read()?.since).toBe(330 * SECOND);
  });
  it('is only for the load hold: disk, memory and delay say nothing here', () => {
    const tracker = new LoadWaitTracker();
    tracker.sync(calm, {}, 0);
    for (const reason of ['disk', 'memory', 'daemon-memory', 'delay', 'unknown'] as const) {
      tracker.sync({ shedOptional: true, holdStarts: false, reason }, {}, SECOND);
      expect(tracker.read()).toBeUndefined();
    }
  });
});

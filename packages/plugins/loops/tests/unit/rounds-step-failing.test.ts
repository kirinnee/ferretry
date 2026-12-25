import { describe, expect, test } from 'bun:test';
import {
  isBusyRefusal,
  notMovingLine,
  NOT_MOVING,
  STEP_FAILING_AFTER_MS,
  StepFailing,
} from '../../daemon/lib/rounds/step-failing.ts';
import { waits } from '../../daemon/lib/rounds/round-waits.ts';

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 24, 0, 5, 0);
const run = { task: 'F1', generation: 1 };

const rig = () => {
  let now = T0;
  const writes: (string | null)[] = [];
  const warnings: string[] = [];
  let broken = false;
  const failing = new StepFailing({
    nowMs: () => now,
    setReason: async (_run, reason) => {
      if (broken) throw new Error('the store is down');
      writes.push(reason);
    },
    warn: what => warnings.push(what),
  });
  return { failing, writes, warnings, advance: (ms: number) => (now += ms), breakStore: () => (broken = true) };
};

describe('a step that fails every time says so on the run after five minutes', () => {
  test('nothing before five minutes, ONE line at five, and it says which step, since when and what next', async () => {
    const r = rig();
    await r.failing.failed(run, 'a step of the run', new Error('the board is down'));
    r.advance(STEP_FAILING_AFTER_MS - 1);
    await r.failing.failed(run, 'a step of the run', new Error('the board is down'));
    expect(r.writes).toEqual([]);
    r.advance(1);
    await r.failing.failed(run, 'a step of the run', new Error('the board is down'));
    expect(r.writes).toHaveLength(1);
    const line = r.writes[0] ?? '';
    expect(line.startsWith(NOT_MOVING)).toBe(true);
    expect(line).toContain('a step of the run: the board is down');
    expect(line).toContain('tried again at every look');
    // and never again for the same failure
    for (let i = 0; i < 5; i += 1) {
      r.advance(MIN);
      await r.failing.failed(run, 'a step of the run', new Error('the board is down'));
    }
    expect(r.writes).toHaveLength(1);
  });

  test('a number in the error is the same failure', async () => {
    const r = rig();
    await r.failing.failed(run, 'a step of the run', new Error('timed out after 31 s'));
    r.advance(STEP_FAILING_AFTER_MS);
    await r.failing.failed(run, 'a step of the run', new Error('timed out after 47 s'));
    expect(r.writes).toHaveLength(1);
  });

  test('another failure starts its five minutes anew, and the old line stays until the new one is written', async () => {
    const r = rig();
    await r.failing.failed(run, 'a step of the run', new Error('the board is down'));
    r.advance(STEP_FAILING_AFTER_MS);
    await r.failing.failed(run, 'a step of the run', new Error('the board is down'));
    expect(r.writes).toHaveLength(1);
    r.advance(MIN);
    await r.failing.failed(run, 'a step of the run', new Error('the git folder is gone'));
    expect(r.writes).toHaveLength(1);
    r.advance(STEP_FAILING_AFTER_MS);
    await r.failing.failed(run, 'a step of the run', new Error('the git folder is gone'));
    expect(r.writes).toHaveLength(2);
    expect(r.writes[1]).toContain('the git folder is gone');
  });

  test('a step that works takes the line away, once', async () => {
    const r = rig();
    await r.failing.failed(run, 'a step of the run', new Error('the board is down'));
    r.advance(STEP_FAILING_AFTER_MS);
    await r.failing.failed(run, 'a step of the run', new Error('the board is down'));
    await r.failing.looked(run, { did: true });
    expect(r.writes.at(-1)).toBeNull();
    const count = r.writes.length;
    await r.failing.looked(run, { did: true });
    await r.failing.looked(run, { did: true });
    expect(r.writes).toHaveLength(count);
  });

  test('a failure that cured itself before five minutes writes nothing at all of its own line', async () => {
    const r = rig();
    await r.failing.failed(run, 'a step of the run', new Error('the board is down'));
    r.advance(MIN);
    await r.failing.looked(run, { did: true });
    expect(r.writes.every(write => write === null)).toBe(true);
  });

  test('the first step that works after a start clears a line an earlier daemon left, once', async () => {
    const r = rig();
    await r.failing.looked(run, { did: true });
    await r.failing.looked(run, { did: true });
    expect(r.writes).toEqual([null]);
  });

  test('a lead nobody can read: silent for five minutes after a start, then the line, and it goes when the roster is complete', async () => {
    const r = rig();
    await r.failing.looked(run, waits('lead-unknown'));
    r.advance(STEP_FAILING_AFTER_MS - MIN);
    await r.failing.looked(run, waits('lead-unknown'));
    expect(r.writes).toEqual([]);
    r.advance(MIN);
    await r.failing.looked(run, waits('lead-unknown'));
    expect(r.writes).toHaveLength(1);
    expect(r.writes[0]).toContain('the lead’s record cannot be read');
    await r.failing.looked(run, { did: true });
    expect(r.writes.at(-1)).toBeNull();
  });

  test('a store that is down is a warning, never a throw', async () => {
    const r = rig();
    r.breakStore();
    await r.failing.failed(run, 'a step of the run', new Error('x'));
    r.advance(STEP_FAILING_AFTER_MS);
    await r.failing.failed(run, 'a step of the run', new Error('x'));
    await r.failing.looked(run, { did: true });
    expect(r.warnings.length).toBeGreaterThan(0);
  });

  test('a busy computer: after five minutes "Waits: this computer is busy (since ...)", not cleared by the refused start itself, gone when a step works', async () => {
    const r = rig();
    await r.failing.busy(run);
    r.advance(STEP_FAILING_AFTER_MS - 1);
    await r.failing.busy(run);
    expect(r.writes).toEqual([]);
    r.advance(1);
    await r.failing.busy(run);
    expect(r.writes).toEqual(['Waits: this computer is busy (since 4:05 PM). It tries again by itself: do nothing.']);
    await r.failing.looked(run, waits('start-refused'));
    expect(r.writes).toHaveLength(1);
    await r.failing.looked(run, { did: true });
    expect(r.writes.at(-1)).toBeNull();
  });

  test('only a refusal that says the computer has no room is busy', () => {
    expect(isBusyRefusal('The machine is overloaded; try again in a few minutes')).toBe(true);
    expect(isBusyRefusal('no such runtime: claude-x')).toBe(false);
  });

  test('the words are in Pacific time and carry the step and the error', () => {
    const line = notMovingLine(T0, 'a step of the run', 'the board is down');
    expect(line).toContain('Not moving since 4:05 PM: a step of the run: the board is down');
  });
});

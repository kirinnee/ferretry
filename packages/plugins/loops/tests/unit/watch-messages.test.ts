/**
 * AT MOST TEN MESSAGES IN 24 HOURS (owner decision, 23 Dec 2026: a yes on the agenda opens no cost without an end). Counted from the Log, which holds only
 * the last 500 checks: at one check every 30 seconds that is about four hours, so the messages themselves have to outlive it.
 */
import { describe, expect, test } from 'bun:test';
import { MAX_WATCH_MESSAGES } from '../../contract/index.ts';
import { quiet, spec, timerRig } from '../support/watch-rig.ts';

const HALF_MIN = 30_000;
const DAY = 24 * 60 * 60 * 1000;
type Rig = Awaited<ReturnType<typeof timerRig>>;

/** A watch every 30 seconds whose every check finds something else. */
const everyCheckNew = async (): Promise<Rig> => {
  const r = await timerRig();
  await r.start('F1', spec({ everySec: 30, rules: [{ kind: 'exit-nonzero' }] }), true);
  let n = 0;
  r.script(() => {
    n += 1;
    return {
      startedAtMs: r.time.clock.nowMs(),
      observation: quiet(r.time.clock, { exitCode: 1, text: String(n), fingerprint: String(n) }),
    };
  });
  return r;
};
const checks = async (r: Rig, count: number, after?: (at: number) => Promise<void>): Promise<void> => {
  for (let i = 0; i < count; i += 1) {
    await r.fire();
    await after?.(i);
    r.time.advance(HALF_MIN);
  }
};
const heard = async (r: Rig, id: string) => await r.store.heard('fy-lead', id, (await r.store.get('F1'))!);
const today = async (r: Rig) => await r.store.messages('F1', r.time.clock.nowMs() - DAY);

describe('at most ten messages in 24 hours', () => {
  test('a day of findings, each another one: ten messages, not one more, however often the lead says "heard"', async () => {
    const r = await everyCheckNew();
    await checks(r, DAY / HALF_MIN - 1, async i => {
      if (i % 40 === 0) await heard(r, `heard-${String(i)}`);
    });
    expect(r.woke).toHaveLength(MAX_WATCH_MESSAGES);
    // What was not told is in the Log and is owed to nobody.
    expect(r.db.rows('SELECT count(*) AS n FROM unsent_wakes')).toEqual([{ n: 0 }]);
    expect((await r.store.recent('F1', 1))[0]).toMatchObject({ outcome: 'wake' });
    expect((await r.store.recent('F1', 1))[0]?.reason).toEndWith('(waits in the Log)');
    expect((await today(r)).told).toBe(MAX_WATCH_MESSAGES);

    // The oldest is a day old: one message again, and it says how much waits.
    await checks(r, 2);
    expect(r.woke).toHaveLength(MAX_WATCH_MESSAGES + 1);
    expect(r.woke.at(-1)?.message).toMatch(
      / \d+ or more findings since the last message are in the Log: `fy watch show F1`\./u,
    );
  });

  test('the tenth says that it is the last, how to hear more, and no more that a cure is heard at once', async () => {
    const r = await everyCheckNew();
    await checks(r, 9);
    const nine = r.woke.map(({ message }) => message);
    expect(nine.every(message => message.includes('fy watch heard F1') && !message.includes(' of 10 '))).toBe(true);
    await checks(r, 5);
    expect(r.woke).toHaveLength(10);
    const tenth = r.woke[9]?.message ?? '';
    expect(tenth).toEndWith(
      "This is message 10 of 10 for today: what the checks find next waits in the Log. To hear more today, stop this watch and start one on a new task; it rests until the owner's yes.",
    );
    expect(tenth).not.toContain('fy watch heard');
    // A new start begins at none, and it asks the owner.
    const row = (await r.store.get('F1'))!;
    await r.store.finish('F1', row, 'stopped', row.stats);
    await r.start('F1', row.spec, false, 1);
    expect((await today(r)).told).toBe(0);
    await checks(r, 3);
    expect(r.woke).toHaveLength(10);
  });

  test('a broken probe counts too; one that broke while nothing could be said is said as soon as a message is free', async () => {
    const r = await everyCheckNew();
    await checks(r, 10);
    r.script(() => ({ startedAtMs: r.time.clock.nowMs(), observation: { at: r.time.clock.now(), status: 'error' } }));
    await checks(r, 20);
    expect(r.woke).toHaveLength(10);
    expect((await r.store.get('F1'))?.brokenReported).toBe(false);
    r.time.advance(DAY);
    await checks(r, 3);
    expect(r.woke).toHaveLength(11);
    expect(r.woke[10]?.message).toContain('broken');
    expect((await today(r)).told).toBe(1);
  });

  test('a lead that was away gets one message for what was one thing, and it counts as one', async () => {
    const r = await everyCheckNew();
    r.failWake();
    await checks(r, 30);
    r.restoreWake();
    r.script(() => ({ startedAtMs: r.time.clock.nowMs(), observation: quiet(r.time.clock) }));
    await checks(r, 1);
    expect(r.woke).toHaveLength(1);
    expect(r.woke[0]?.message).toContain('9 earlier checks also found something');
    expect(r.woke[0]?.message).toContain('20 findings since the last message are in the Log');
    expect(r.woke[0]?.message).not.toContain('10 of 10');
    expect((await today(r)).told).toBe(1);
    expect(r.db.rows('SELECT count(*) AS n FROM unsent_wakes')).toEqual([{ n: 0 }]);
  });

  test('a lead that was away for 30 hours hears a thing that goes on once a day again, not at every check', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 3600, rules: [{ kind: 'exit-nonzero' }] }), true);
    r.script(() => ({
      startedAtMs: r.time.clock.nowMs(),
      observation: quiet(r.time.clock, { exitCode: 1, text: 'down', fingerprint: 'down' }),
    }));
    const hours = async (count: number): Promise<number> => {
      for (let i = 0; i < count; i += 1) {
        await r.fire();
        r.time.advance(3_600_000);
      }
      return r.woke.length;
    };
    r.failWake();
    await hours(30);
    r.restoreWake();
    const back = await hours(2);
    expect(back).toBeGreaterThan(0);
    // The wakes older than a day were never sent and never will be: they owe nothing.
    expect(r.db.rows('SELECT count(*) AS n FROM unsent_wakes')).not.toEqual([{ n: 0 }]);
    expect(await hours(12)).toBe(back);
    expect(await hours(10)).toBe(back + 1);
  });

  test('a thing that goes on is one message a day, and what is only seen again uses none', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 30, rules: [{ kind: 'exit-nonzero' }] }), true);
    r.script(() => ({
      startedAtMs: r.time.clock.nowMs(),
      observation: quiet(r.time.clock, { exitCode: 1, text: 'down', fingerprint: 'down' }),
    }));
    await checks(r, 50);
    expect([r.woke.length, (await today(r)).told]).toEqual([1, 1]);
    // Heard: told again at once, and that one counts.
    await heard(r, 'heard-1');
    await checks(r, 5);
    expect([r.woke.length, (await today(r)).told]).toEqual([2, 2]);
  });
});

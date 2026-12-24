import { describe, expect, test } from 'bun:test';
import { quiet, spec, timerRig } from '../support/watch-rig.ts';

const MIN = 60_000;
type Rig = Awaited<ReturnType<typeof timerRig>>;

const finds = (r: Rig, text: string) =>
  r.script(() => ({ startedAtMs: r.time.clock.nowMs(), observation: quiet(r.time.clock, { text }) }));
const owedCount = (r: Rig) => (r.db.rows('SELECT count(*) AS n FROM unsent_wakes')[0] as { n: number }).n;

/** The lead is away for `n` checks that each find the same thing: `n` wakes are owed. */
const awayFor = async (r: Rig, n: number, text = 'ERROR boom') => {
  finds(r, text);
  r.failWake();
  for (let i = 0; i < n; i += 1) {
    await r.fire();
    r.time.advance(MIN);
  }
  expect(owedCount(r)).toBe(n);
};

/** The lead is reachable again and the next check finds nothing: only what was owed can be sent. */
const back = async (r: Rig) => {
  r.restoreWake();
  r.script(() => ({ startedAtMs: r.time.clock.nowMs(), observation: quiet(r.time.clock) }));
  await r.fire();
};

describe('a lead that was away is told once', () => {
  test('one owed wake is sent as it is, with no count', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 60 }), true);
    await awayFor(r, 1);
    await back(r);
    expect(r.woke).toHaveLength(1);
    expect(r.woke[0]?.message).not.toContain('earlier');
    expect(owedCount(r)).toBe(0);
  });

  test('seven owed wakes of the same finding are one message: the newest, with the count', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 60 }), true);
    await awayFor(r, 7);
    const newest = (
      r.db.rows('SELECT send_id AS id FROM unsent_wakes ORDER BY tick_at DESC LIMIT 1')[0] as { id: string }
    ).id;
    await back(r);
    expect(r.woke).toHaveLength(1);
    expect(r.woke[0]?.sendId).toBe(newest);
    expect(r.woke[0]?.message).toContain('6 earlier checks found the same while you were away.');
    expect(owedCount(r)).toBe(0);
    // and nothing is sent again
    r.time.advance(15_000);
    await r.fire();
    expect(r.woke).toHaveLength(1);
  });

  test('two owed wakes say "1 earlier check"', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 60 }), true);
    await awayFor(r, 2);
    await back(r);
    expect(r.woke).toHaveLength(1);
    expect(r.woke[0]?.message).toContain('1 earlier check found the same while you were away.');
  });

  test('a send that fails loses none of them', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 60 }), true);
    await awayFor(r, 3);
    r.script(() => ({ startedAtMs: r.time.clock.nowMs(), observation: quiet(r.time.clock) }));
    r.time.advance(15_000);
    await r.fire();
    expect(owedCount(r)).toBe(3);
    await back(r);
    expect(r.woke).toHaveLength(1);
    expect(owedCount(r)).toBe(0);
  });

  test('a different finding in between is told on its own', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 60 }), true);
    r.failWake();
    finds(r, 'ERROR boom');
    for (let i = 0; i < 2; i += 1) {
      await r.fire();
      r.time.advance(MIN);
    }
    // a probe that failed is another finding than a word that was found
    r.script(() => ({
      startedAtMs: r.time.clock.nowMs(),
      observation: quiet(r.time.clock, { status: 'error', exitCode: 1 }),
    }));
    await r.fire();
    r.time.advance(MIN);
    expect(owedCount(r)).toBe(3);
    await back(r);
    expect(r.woke.length).toBe(2);
    expect(owedCount(r)).toBe(0);
  });

  test('the marks come after the send and the newest comes last: a daemon that ends in between repeats at most one', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 60 }), true);
    await awayFor(r, 4);
    const ticks = (r.db.rows('SELECT tick_at AS t FROM unsent_wakes ORDER BY tick_at') as { t: number }[]).map(
      row => row.t,
    );
    const marks: { tick: number; sentBefore: number }[] = [];
    const mark = r.store.sent.bind(r.store);
    r.store.sent = async (task: string, tickAt: number) => {
      marks.push({ tick: tickAt, sentBefore: r.woke.length });
      await mark(task, tickAt);
    };
    await back(r);
    expect(r.woke).toHaveLength(1);
    expect(marks.map(m => m.tick)).toEqual(ticks);
    expect(marks.every(m => m.sentBefore === 1)).toBe(true);
    expect(owedCount(r)).toBe(0);
  });

  test('a watch whose store was full says "or more": the count is a floor', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 60 }), true);
    await awayFor(r, 20);
    // 25 checks were owed, the store keeps the newest 20
    r.script(() => ({ startedAtMs: r.time.clock.nowMs(), observation: quiet(r.time.clock, { text: 'ERROR boom' }) }));
    r.failWake();
    for (let i = 0; i < 5; i += 1) {
      await r.fire();
      r.time.advance(MIN);
    }
    expect(owedCount(r)).toBe(20);
    await back(r);
    expect(r.woke).toHaveLength(1);
    expect(r.woke[0]?.message).toContain('19 or more earlier checks found the same while you were away.');
  });

  test('the lead changed while wakes were owed: the present lead gets the one message', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 60 }), true);
    await awayFor(r, 3);
    r.db.exec("UPDATE watches SET lead = 'new-lead' WHERE task = 'F1'");
    await back(r);
    expect(r.woke).toHaveLength(1);
    expect(r.woke[0]?.lead).toBe('new-lead');
  });

  test('a watch that is stopped by a later wake of the same list sends nothing of what it owed', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 60 }), true);
    await awayFor(r, 3);
    r.endTask('F1', 'dropped');
    await back(r);
    expect(r.woke).toEqual([]);
    expect(owedCount(r)).toBe(0);
  });
});

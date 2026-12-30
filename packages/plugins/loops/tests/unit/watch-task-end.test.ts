import { describe, expect, test } from 'bun:test';
import { stopWatch } from '../../contract/index.ts';
import { taskEndOf, topicClosedOf } from '../../daemon/lib/watch/wiring.ts';
import type { TaskEnd } from '../../daemon/lib/watch/timer.ts';
import { quiet, spec, T0, timerRig } from '../support/watch-rig.ts';

const MIN = 60_000;
/** The two that end a watch at once. A DONE task lets the next due check run once more first. */
const AT_ONCE: readonly TaskEnd[] = ['dropped', 'superseded'];
type Rig = Awaited<ReturnType<typeof timerRig>>;

/** A probe that finds what the lead is woken for, every time. */
const alarming = (r: Rig) =>
  r.script(() => ({ startedAtMs: r.time.clock.nowMs(), observation: quiet(r.time.clock, { text: 'ERROR boom' }) }));

describe('a task that ended ends its watches', () => {
  for (const how of AT_ONCE) {
    test(`${how}: the watch is stopped at once and the lead is never woken`, async () => {
      const r = await timerRig();
      await r.start('F1', spec(), true);
      alarming(r);
      r.endTask('F1', how);
      await r.fire();
      expect(r.ran).toEqual([]);
      expect(r.woke).toEqual([]);
      expect((await r.store.get('F1'))?.state).toBe('stopped');
      // and it stays over
      r.time.advance(MIN);
      await r.fire();
      expect(r.ran).toEqual([]);
      expect(r.woke).toEqual([]);
    });

    test(`${how}, after a daemon restart: the Board is asked before the first wake and the watch ends`, async () => {
      const r = await timerRig();
      await r.start('F1', spec(), true);
      r.script(() => ({ startedAtMs: r.time.clock.nowMs(), observation: quiet(r.time.clock) }));
      await r.fire();
      expect(r.ran).toEqual(['F1']);
      alarming(r);
      r.endTask('F1', how);
      r.boardAsked.length = 0;
      const restarted = r.restart();
      r.time.advance(MIN);
      await restarted.tick();
      await restarted.settled();
      expect(r.boardAsked).toContain('F1');
      expect(r.ran).toEqual(['F1']);
      expect(r.woke).toEqual([]);
      expect((await r.store.get('F1'))?.state).toBe('stopped');
    });

    test(`${how} while the probe runs: the wake already on its way is not sent`, async () => {
      const r = await timerRig();
      await r.start('F1', spec(), true);
      alarming(r);
      const held = r.holdProbe();
      await r.timer.tick();
      expect(r.ran).toEqual(['F1']);
      r.endTask('F1', how);
      held.release();
      await r.timer.settled();
      expect(r.woke).toEqual([]);
      expect((await r.store.get('F1'))?.state).toBe('stopped');
    });

    test(`${how} while a wake is owed: it is never sent and is forgotten`, async () => {
      const r = await timerRig();
      await r.start('F1', spec({ everySec: 3600 }), true);
      alarming(r);
      r.failWake();
      await r.fire();
      expect(r.db.rows('SELECT count(*) AS n FROM unsent_wakes')[0]).toEqual({ n: 1 });
      r.endTask('F1', how);
      r.restoreWake();
      r.time.advance(15_000);
      await r.fire();
      expect(r.woke).toEqual([]);
      expect(r.db.rows('SELECT count(*) AS n FROM unsent_wakes')[0]).toEqual({ n: 0 });
      expect((await r.store.get('F1'))?.state).toBe('stopped');
    });
  }

  test('a task that goes on keeps its watch: it runs and wakes as before', async () => {
    const r = await timerRig();
    await r.start('F1', spec(), true);
    alarming(r);
    await r.fire();
    expect(r.ran).toEqual(['F1']);
    expect(r.woke).toHaveLength(1);
    expect((await r.store.get('F1'))?.state).toBe('active');
  });

  test('a task that comes back does not get its old watch back by itself', async () => {
    const r = await timerRig();
    await r.start('F1', spec(), true);
    alarming(r);
    r.endTask('F1', 'dropped');
    await r.fire();
    r.reopenTask('F1');
    r.time.advance(MIN);
    await r.fire();
    expect(r.ran).toEqual([]);
    expect(r.woke).toEqual([]);
    expect((await r.store.get('F1'))?.state).toBe('stopped');
  });

  test("another task's watch is not touched", async () => {
    const r = await timerRig();
    await r.start('F1', spec(), true);
    await r.start('F2', spec(), true);
    alarming(r);
    r.endTask('F1', 'dropped');
    await r.fire();
    expect(r.ran).toEqual(['F2']);
    expect((await r.store.get('F1'))?.state).toBe('stopped');
    expect((await r.store.get('F2'))?.state).toBe('active');
  });

  test('a Board that is off or cannot be read ends nothing; the next pass that can read ends it', async () => {
    for (const mode of ['off', 'throws'] as const) {
      const r = await timerRig();
      await r.start('F1', spec(), true);
      alarming(r);
      r.setBoard(mode);
      r.endTask('F1', 'dropped');
      await r.fire();
      expect(r.ran).toEqual(['F1']);
      expect((await r.store.get('F1'))?.state).toBe('active');
      r.setBoard('on');
      r.time.advance(MIN);
      await r.fire();
      expect(r.ran).toEqual(['F1']);
      expect((await r.store.get('F1'))?.state).toBe('stopped');
    }
  });

  test('a watch whose window ended sends what it owed when its task is done, and nothing when it was dropped or superseded after', async () => {
    for (const [how, sent] of [
      ['done', 1],
      ['dropped', 0],
      ['superseded', 0],
    ] as const) {
      const r = await timerRig();
      await r.start('F1', spec({ everySec: 3600 }), true);
      alarming(r);
      r.failWake();
      await r.fire();
      const row = await r.store.get('F1');
      await r.store.finish('F1', row!, 'ended', row!.stats);
      r.endTask('F1', how);
      r.restoreWake();
      r.time.advance(15_000);
      await r.fire();
      expect(r.woke).toHaveLength(sent);
    }
  });

  test('a watch that was already stopped is left alone', async () => {
    const r = await timerRig();
    await r.start('F1', spec(), true);
    const row = await r.store.get('F1');
    await r.store.finish('F1', row!, 'stopped', stopWatch(row!.stats, r.time.clock.now()));
    r.endTask('F1', 'dropped');
    await r.fire();
    expect(r.boardAsked).toEqual([]);
  });
});

describe('a task that is DONE: the due check runs once more, tells once, then the watch ends', () => {
  test('a merge makes the task done and the watch waits for the merge: one wake, then ended', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 60 }), true);
    alarming(r);
    r.endTask('F1', 'done');
    await r.fire();
    expect(r.ran).toEqual(['F1']);
    expect(r.woke).toHaveLength(1);
    expect((await r.store.get('F1'))?.state).toBe('ended');
    for (let i = 0; i < 3; i += 1) {
      r.time.advance(MIN);
      await r.fire();
    }
    expect(r.ran).toEqual(['F1']);
    expect(r.woke).toHaveLength(1);
  });

  test('a done task whose check says nothing: no wake, and the watch is ended', async () => {
    const r = await timerRig();
    await r.start('F1', spec(), true);
    r.script(() => ({ startedAtMs: r.time.clock.nowMs(), observation: quiet(r.time.clock) }));
    r.endTask('F1', 'done');
    await r.fire();
    expect(r.ran).toEqual(['F1']);
    expect(r.woke).toEqual([]);
    expect((await r.store.get('F1'))?.state).toBe('ended');
  });

  test('a done task waits for its next check: until then the watch stays', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 3600 }), true);
    r.script(() => ({ startedAtMs: r.time.clock.nowMs(), observation: quiet(r.time.clock) }));
    await r.fire();
    r.endTask('F1', 'done');
    r.time.advance(15_000);
    await r.fire();
    expect(r.ran).toEqual(['F1']);
    expect((await r.store.get('F1'))?.state).toBe('active');
    r.time.advance(3600_000);
    alarming(r);
    await r.fire();
    expect(r.ran).toEqual(['F1', 'F1']);
    expect(r.woke).toHaveLength(1);
    expect((await r.store.get('F1'))?.state).toBe('ended');
  });

  test('done, then a restart, then the due check: at most one wake in all', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 3600 }), true);
    r.script(() => ({ startedAtMs: r.time.clock.nowMs(), observation: quiet(r.time.clock) }));
    await r.fire();
    r.endTask('F1', 'done');
    alarming(r);
    const restarted = r.restart();
    for (let i = 0; i < 4; i += 1) {
      r.time.advance(3600_000);
      await restarted.tick();
      await restarted.settled();
    }
    expect(r.ran).toEqual(['F1', 'F1']);
    expect(r.woke).toHaveLength(1);
    expect((await r.store.get('F1'))?.state).toBe('ended');
  });

  test('the last check cannot send its wake: the watch ends but keeps what is owed, and the lead hears it once the send works', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 3600 }), true);
    alarming(r);
    r.endTask('F1', 'done');
    r.failWake();
    await r.fire();
    expect(r.woke).toEqual([]);
    expect((await r.store.get('F1'))?.state).toBe('ended');
    r.restoreWake();
    r.time.advance(15_000);
    await r.fire();
    expect(r.woke).toHaveLength(1);
    r.time.advance(3600_000);
    await r.fire();
    expect(r.woke).toHaveLength(1);
    expect(r.ran).toEqual(['F1']);
  });

  test('the daemon stops during the last check: the watch stays, and after the restart the check runs again and tells once', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 3600 }), true);
    alarming(r);
    r.endTask('F1', 'done');
    const held = r.holdProbe();
    await r.timer.tick();
    r.timer.shutdown();
    held.release();
    await r.timer.settled();
    expect(r.woke).toEqual([]);
    expect((await r.store.get('F1'))?.state).toBe('active');
    const restarted = r.restart();
    r.time.advance(15_000);
    await restarted.tick();
    await restarted.settled();
    expect(r.ran).toEqual(['F1', 'F1']);
    expect(r.woke).toHaveLength(1);
    expect((await r.store.get('F1'))?.state).toBe('ended');
  });

  test('a watch nobody approved, or one whose approval no longer matches, ends with a done task and nothing runs', async () => {
    const r = await timerRig();
    await r.start('F1', spec(), false);
    await r.start('F2', spec(), true);
    r.db.exec("UPDATE watches SET spec_json = replace(spec_json, 'app.log', 'secrets.txt') WHERE task = 'F2'");
    r.endTask('F1', 'done');
    r.endTask('F2', 'done');
    await r.fire();
    expect(r.ran).toEqual([]);
    expect((await r.store.get('F1'))?.state).toBe('stopped');
    expect((await r.store.get('F2'))?.state).toBe('stopped');
  });

  test('an approved watch of a done task whose folder cannot be read waits: nothing runs, then one check, one wake, ended', async () => {
    const r = await timerRig();
    await r.start('F1', spec(), true);
    alarming(r);
    r.endTask('F1', 'done');
    r.folder.current = undefined;
    await r.fire();
    expect(r.ran).toEqual([]);
    expect((await r.store.get('F1'))?.state).toBe('active');
    r.folder.current = '/lead-folder';
    r.time.advance(15_000);
    await r.fire();
    expect(r.ran).toEqual(['F1']);
    expect(r.woke).toHaveLength(1);
    expect((await r.store.get('F1'))?.state).toBe('ended');
  });

  test('the lead not known yet AND no folder: the watch of a done task waits, then runs once', async () => {
    const r = await timerRig({ leadExists: 'unknown' });
    await r.start('F1', spec(), true);
    alarming(r);
    r.endTask('F1', 'done');
    r.folder.current = undefined;
    await r.fire();
    expect(r.ran).toEqual([]);
    expect((await r.store.get('F1'))?.state).toBe('active');
    r.setLead('live');
    r.folder.current = '/lead-folder';
    r.time.advance(15_000);
    await r.fire();
    expect(r.ran).toEqual(['F1']);
    expect(r.woke).toHaveLength(1);
    expect((await r.store.get('F1'))?.state).toBe('ended');
  });

  test('an older owed wake survives a last check that owes nothing itself', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 60 }), true);
    alarming(r);
    r.failWake();
    await r.fire();
    expect(r.db.rows('SELECT count(*) AS n FROM unsent_wakes')[0]).toEqual({ n: 1 });
    r.endTask('F1', 'done');
    r.script(() => ({ startedAtMs: r.time.clock.nowMs(), observation: quiet(r.time.clock) }));
    r.time.advance(MIN);
    await r.fire();
    expect((await r.store.get('F1'))?.state).toBe('ended');
    expect(r.woke).toEqual([]);
    r.restoreWake();
    r.time.advance(15_000);
    await r.fire();
    expect(r.woke).toHaveLength(1);
  });

  test('a lead whose records are not loaded yet makes the watch of a done task wait, as before', async () => {
    const r = await timerRig({ leadExists: 'unknown' });
    await r.start('F1', spec(), true);
    r.endTask('F1', 'done');
    await r.fire();
    expect(r.ran).toEqual([]);
    expect((await r.store.get('F1'))?.state).toBe('active');
  });

  test('the task turns done while a check runs: that check is the last one, one wake, then ended', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 60 }), true);
    alarming(r);
    const held = r.holdProbe();
    await r.timer.tick();
    r.endTask('F1', 'done');
    held.release();
    await r.timer.settled();
    expect(r.woke).toHaveLength(1);
    expect((await r.store.get('F1'))?.state).toBe('ended');
    r.time.advance(MIN);
    await r.fire();
    expect(r.woke).toHaveLength(1);
    expect(r.ran).toEqual(['F1']);
  });

  test('a check that throws does not end the watch of a done task: the due check runs again and then ends it', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 60 }), true);
    r.endTask('F1', 'done');
    r.script(() => {
      throw new Error('the probe exploded');
    });
    await r.fire();
    expect(r.warnings).toContain('a watch check failed');
    expect((await r.store.get('F1'))?.state).toBe('active');
    r.script(() => ({ startedAtMs: r.time.clock.nowMs(), observation: quiet(r.time.clock) }));
    r.time.advance(15_000);
    await r.fire();
    expect((await r.store.get('F1'))?.state).toBe('ended');
  });

  test('a watch that cannot be ended says so and stays; the next pass ends it', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 60 }), true);
    r.endTask('F1', 'done');
    r.script(() => ({ startedAtMs: r.time.clock.nowMs(), observation: quiet(r.time.clock) }));
    const real = r.store.finish.bind(r.store);
    let down = true;
    r.store.finish = async (...args: Parameters<typeof real>) => {
      if (down) throw new Error('the store is down');
      return await real(...args);
    };
    await r.fire();
    expect(r.warnings).toContain('a watch could not be ended');
    expect((await r.store.get('F1'))?.state).toBe('active');
    down = false;
    r.time.advance(MIN);
    await r.fire();
    expect((await r.store.get('F1'))?.state).toBe('ended');
    expect(r.woke).toEqual([]);
  });

  test('a wake owed before the task was done is still retried, as today', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 3600 }), true);
    alarming(r);
    r.failWake();
    await r.fire();
    r.endTask('F1', 'done');
    r.restoreWake();
    r.time.advance(15_000);
    await r.fire();
    expect(r.woke).toHaveLength(1);
  });
});

describe('a task whose plan was replaced: the watch rests', () => {
  test('no probe, no wake, nothing deleted; after the yes it goes on', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 60 }), true);
    alarming(r);
    r.failWake();
    await r.fire();
    expect(r.ran).toEqual(['F1']);
    expect(r.db.rows('SELECT count(*) AS n FROM unsent_wakes')[0]).toEqual({ n: 1 });
    r.endTask('F1', 'rests');
    r.restoreWake();
    for (let i = 0; i < 3; i += 1) {
      r.time.advance(MIN);
      await r.fire();
    }
    expect(r.ran).toEqual(['F1']);
    expect(r.woke).toEqual([]);
    expect((await r.store.get('F1'))?.state).toBe('active');
    expect(r.db.rows('SELECT count(*) AS n FROM unsent_wakes')[0]).toEqual({ n: 1 });
    r.reopenTask('F1');
    r.time.advance(MIN);
    await r.fire();
    expect(r.ran).toHaveLength(2);
    expect(r.woke.length).toBeGreaterThanOrEqual(1);
  });

  test('a resting watch says so once in the log, again for a new rest, and a restart says it again', async () => {
    const said = (r: Awaited<ReturnType<typeof timerRig>>) =>
      r.warnings.filter(what => what === 'a watch rests: its plan was replaced and has no yes yet').length;
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 60 }), true);
    r.endTask('F1', 'rests');
    for (let i = 0; i < 3; i += 1) {
      await r.fire();
      r.time.advance(MIN);
    }
    expect(said(r)).toBe(1);
    r.reopenTask('F1');
    r.script(() => ({ startedAtMs: r.time.clock.nowMs(), observation: quiet(r.time.clock) }));
    await r.fire();
    r.time.advance(MIN);
    r.endTask('F1', 'rests');
    await r.fire();
    expect(said(r)).toBe(2);
    // a daemon restart while the watch rests: still no probe, and the rest is said again by the new timer
    const ranBefore = r.ran.length;
    const restarted = r.restart();
    r.time.advance(MIN);
    await restarted.tick();
    await restarted.settled();
    expect(r.ran).toHaveLength(ranBefore);
    expect(said(r)).toBe(3);
  });

  test('a resting watch whose window ends on its day still ends', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 60, window: { until: new Date(T0 + 10 * MIN).toISOString() } }), true);
    r.endTask('F1', 'rests');
    await r.fire();
    r.time.advance(11 * MIN);
    await r.fire();
    expect(r.ran).toEqual([]);
    expect((await r.store.get('F1'))?.state).toBe('ended');
  });

  test('a Board that cannot be read does not rest the watch: it goes on as today', async () => {
    const r = await timerRig();
    await r.start('F1', spec(), true);
    alarming(r);
    r.endTask('F1', 'rests');
    r.setBoard('throws');
    await r.fire();
    expect(r.ran).toEqual(['F1']);
    expect(r.woke).toHaveLength(1);
  });
});

describe('two wakes owed when the watch ends: neither is sent', () => {
  const owedTwice = async (r: Awaited<ReturnType<typeof timerRig>>) => {
    await r.start('F1', spec({ everySec: 60 }), true);
    alarming(r);
    r.failWake();
    await r.fire();
    r.time.advance(MIN);
    await r.fire();
    expect(r.db.rows('SELECT count(*) AS n FROM unsent_wakes')[0]).toEqual({ n: 2 });
  };

  test('the task is dropped: nobody is woken and no wake is left', async () => {
    const r = await timerRig();
    await owedTwice(r);
    r.endTask('F1', 'dropped');
    r.restoreWake();
    r.time.advance(15_000);
    await r.fire();
    expect(r.woke).toEqual([]);
    expect(r.db.rows('SELECT count(*) AS n FROM unsent_wakes')[0]).toEqual({ n: 0 });
    expect((await r.store.get('F1'))?.state).toBe('stopped');
  });

  test('the task is done and the approval no longer matches: nobody is woken and no wake is left', async () => {
    const r = await timerRig();
    await owedTwice(r);
    r.db.exec("UPDATE watches SET spec_json = replace(spec_json, 'app.log', 'secrets.txt') WHERE task = 'F1'");
    r.endTask('F1', 'done');
    r.restoreWake();
    r.time.advance(15_000);
    await r.fire();
    expect(r.woke).toEqual([]);
    expect(r.db.rows('SELECT count(*) AS n FROM unsent_wakes')[0]).toEqual({ n: 0 });
    expect((await r.store.get('F1'))?.state).toBe('stopped');
  });
});

describe('a finding made while the plan is being replaced is not lost', () => {
  test('it is kept as owed with its check recorded, and the lead hears it after the yes', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 60 }), true);
    alarming(r);
    const held = r.holdProbe();
    await r.timer.tick();
    r.endTask('F1', 'rests');
    held.release();
    await r.timer.settled();
    expect(r.woke).toEqual([]);
    expect((await r.store.get('F1'))?.stats.checks).toBe(1);
    expect(r.db.rows('SELECT count(*) AS n FROM unsent_wakes')[0]).toEqual({ n: 1 });
    r.time.advance(15_000);
    await r.fire();
    expect(r.woke).toEqual([]);
    r.reopenTask('F1');
    r.time.advance(15_000);
    await r.fire();
    expect(r.woke.length).toBeGreaterThanOrEqual(1);
    expect(r.woke[0]?.sendId).toBe(`watch:F1:${String(T0)}`);
  });
});

describe('the last wake of a done task whose last check could not run', () => {
  test('says so, once, and the watch ends', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 60 }), true);
    r.script(() => ({ startedAtMs: r.time.clock.nowMs(), observation: { at: r.time.clock.now(), status: 'error' } }));
    r.endTask('F1', 'done');
    await r.fire();
    expect(r.woke).toHaveLength(1);
    expect(r.woke[0]?.message).toContain('The task is done, so this was the last check');
    expect((await r.store.get('F1'))?.state).toBe('ended');
  });

  test('a last check that ran well adds nothing to its words', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 60 }), true);
    alarming(r);
    r.endTask('F1', 'done');
    await r.fire();
    expect(r.woke).toHaveLength(1);
    expect(r.woke[0]?.message).not.toContain('last check');
  });
});

describe('an older owed wake of an approval that no longer matches', () => {
  test('is deleted with the watch of a done task: its command is not the approved one any more', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 3600 }), true);
    alarming(r);
    r.failWake();
    await r.fire();
    expect(r.db.rows('SELECT count(*) AS n FROM unsent_wakes')[0]).toEqual({ n: 1 });
    r.db.exec("UPDATE watches SET spec_json = replace(spec_json, 'app.log', 'secrets.txt') WHERE task = 'F1'");
    r.endTask('F1', 'done');
    r.restoreWake();
    r.time.advance(15_000);
    await r.fire();
    expect((await r.store.get('F1'))?.state).toBe('stopped');
    expect(r.db.rows('SELECT count(*) AS n FROM unsent_wakes')[0]).toEqual({ n: 0 });
    expect(r.woke).toEqual([]);
  });
});

describe('a closed topic', () => {
  test('nothing is checked and nobody is woken, also not for what was owed; open again it goes on', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 60 }), true);
    alarming(r);
    r.failWake();
    await r.fire();
    r.restoreWake();
    r.closed.add('F1');
    for (let i = 0; i < 3; i += 1) {
      r.time.advance(MIN);
      await r.fire();
    }
    expect([r.ran, r.woke]).toEqual([['F1'], []]);
    expect((await r.store.get('F1'))?.state).toBe('active');
    r.closed.delete('F1');
    r.time.advance(MIN);
    await r.fire();
    expect(r.ran).toHaveLength(2);
    expect(r.woke).not.toEqual([]);
  });

  test('is the topic the task stands under, as Asks says it; no topic, no Board and no Asks are none', async () => {
    const asked: string[] = [];
    const ask = async (effectiveTopic: unknown, state?: string) =>
      await topicClosedOf(
        () => ({ card: async () => ({ effectiveTopic }) }) as never,
        () => ({
          readTopic: async (id: string) => {
            asked.push(id);
            return state === undefined ? undefined : ({ state } as never);
          },
        }),
        'F1',
      );
    const topic = { ferret: 'fy-lead', id: 'A7' };
    expect(await ask(topic, 'archived')).toBe(true);
    expect(await ask(topic, 'open')).toBe(false);
    expect(await ask(topic)).toBe(false);
    expect(asked).toEqual(['A7', 'A7', 'A7']);
    expect(await ask(null, 'archived')).toBe(false);
    const board = () => ({ card: async () => ({ effectiveTopic: topic }) }) as never;
    expect(await topicClosedOf(board, () => undefined, 'F1')).toBe(false);
    expect(
      await topicClosedOf(
        () => undefined,
        () => undefined,
        'F1',
      ),
    ).toBe(false);
  });
});

describe('how the Board answers (taskEndOf)', () => {
  const card = (stage: string, dropped: unknown = null) => ({ work: { stage }, dropped, history: [] });
  const ask = async (view: unknown) => await taskEndOf(() => ({ card: async () => view }) as never, 'F1');

  test('only dropped, done and superseded end a watch', async () => {
    expect(await ask(card('dropped'))).toBe('dropped');
    expect(await ask(card('done'))).toBe('done');
    expect(await ask(card('superseded'))).toBe('superseded');
    expect(await ask(card('work', { reason: 'no', at: 'x' }))).toBe('dropped');
  });

  test('built, proven, held (stalled), parked, snoozed-work and failed tasks keep their watch', async () => {
    for (const stage of [
      'triage',
      'discovery',
      'spec',
      'plans',
      'work',
      'built',
      'proven',
      'stalled',
      'parked',
      'failed',
    ])
      expect(await ask(card(stage))).toBeUndefined();
  });

  test('a replaced plan with no yes yet rests the watch; a task that never had a plan, or has a yes, does not', async () => {
    const approvedByOwner = { type: 'spec-approved', version: 1, via: 'owner' };
    const written = { type: 'spec-written', version: 2, bytes: 1, approver: 'owner' };
    const withSpec = (version: number, approved: boolean, history: readonly object[]) => ({
      work: { stage: 'spec', spec: { version, bytes: 1, ...(approved ? { approved: { by: 'owner' } } : {}) } },
      dropped: null,
      history,
    });
    // an owner's yes in the history, none on the plan that stands
    expect(await ask(withSpec(2, false, [written, approvedByOwner]))).toBe('rests');
    // a plan rewritten BEFORE anybody approved it
    expect(await ask(withSpec(2, false, [written]))).toBeUndefined();
    expect(await ask(withSpec(1, false, []))).toBeUndefined();
    // the plan that stands has its yes
    expect(await ask(withSpec(2, true, [written, approvedByOwner]))).toBeUndefined();
    // its lead's yes counts like the owner's, the rule that needs none is nobody's
    expect(await ask(withSpec(2, false, [{ ...approvedByOwner, via: 'lead' }]))).toBe('rests');
    expect(await ask(withSpec(2, false, [{ ...approvedByOwner, via: 'none' }]))).toBeUndefined();
    expect(await ask({ work: { stage: 'spec' }, dropped: null, history: [] })).toBeUndefined();
  });

  test('a task the Board does not know, or no Board, says nothing', async () => {
    expect(await ask(undefined)).toBeUndefined();
    expect(await taskEndOf(() => undefined, 'F1')).toBeUndefined();
  });
});

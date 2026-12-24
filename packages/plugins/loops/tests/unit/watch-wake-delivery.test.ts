/**
 * EVERY WAKE IS ONE TRY AT THE DOOR (through the real timer): a try sets its time to now before the send, a stamp leaves the count 24
 * hours after its last try whatever became of the delivery, a delivery older than 24 hours is dropped and never sent, and a wake is asked
 * again directly before it is sent (a stop, another start or a changed approval that landed in between sends nothing).
 */
import { describe, expect, test } from 'bun:test';
import { DEFAULT_MAX_WAKES_PER_DAY, WAKE_DAY_MS } from '../../contract/index.ts';
import { emptyStats } from '../../contract/index.ts';
import { bindingDigest } from '../../daemon/lib/watch/approval.ts';
import { LEAD, quiet, spec, T0, timerRig } from '../support/watch-rig.ts';

const HOUR = 60 * 60 * 1000;

async function rig() {
  const r = await timerRig();
  r.script(() => ({ startedAtMs: r.time.clock.nowMs(), observation: quiet(r.time.clock, { text: 'ERROR boom' }) }));
  await r.start('F1', spec({ rules: [{ kind: 'contains', text: 'ERROR' }] }), true);
  const inDay = async (extraMs = 0) => {
    const read = await r.wakes.read('F1', 1, r.time.clock.nowMs() + extraMs);
    return read.ok ? read.facts.inDay : -1;
  };
  return { ...r, inDay };
}

describe('a delivery that is retried', () => {
  test('a retry 23 hours later counts from that try', async () => {
    const r = await rig();
    r.failWake();
    await r.fire(); // hit: reserved, not delivered
    expect(r.woke).toHaveLength(0);
    expect((await r.store.unsent(10, 0)).length).toBe(1);
    r.time.advance(23 * HOUR);
    r.restoreWake();
    await r.fire();
    expect(r.woke).toHaveLength(1); // delivered by the retry
    expect(await r.inDay()).toBe(1);
    expect(await r.inDay(24 * HOUR - 1000)).toBe(1); // counted from the try at 23 hours, not from the first
    expect(await r.inDay(WAKE_DAY_MS + 1000)).toBe(0);
  });

  test('a delivery older than 24 hours is dropped and never sent', async () => {
    const r = await rig();
    r.failWake();
    await r.fire();
    r.time.advance(25 * HOUR);
    r.restoreWake();
    await r.fire();
    expect(r.woke).toHaveLength(0);
    expect(await r.store.unsent(10, 0)).toHaveLength(0);
  });

  test('a crash between the reservation and the outbox: the allowance is free again 24 hours later and the next hit wakes', async () => {
    const r = await rig();
    for (let i = 0; i < DEFAULT_MAX_WAKES_PER_DAY; i += 1)
      await r.wakes.reserveWake({
        task: 'F1',
        generation: 1,
        nowMs: T0,
        tick: T0 + i,
        reported: undefined,
        setReported: false,
      }); // reserved, then the process died: no outbox row, nothing sent
    r.time.advance(24 * HOUR + 1000);
    await r.fire();
    expect(r.woke).toHaveLength(1);
    expect((await r.store.get('F1'))?.state).toBe('active');
  });
});

describe('asked again directly before the send', () => {
  test('a stop that lands while the reservation is written sends nothing; the stamp stays', async () => {
    const r = await rig();
    const original = r.wakes.reserveWake.bind(r.wakes);
    r.wakes.reserveWake = async (...args: Parameters<typeof original>) => {
      const answer = await original(...args);
      const row = await r.store.get('F1');
      if (row !== undefined) await r.store.finish('F1', row, 'stopped', row.stats, undefined);
      return answer;
    };
    await r.fire();
    expect(r.woke).toHaveLength(0);
    expect(await r.inDay()).toBe(1);
  });

  test('the last check itself: a stop that lands during it, an unreadable file or a stop mark that appeared sends nothing', async () => {
    for (const what of ['abort', 'unreadable', 'mark'] as const) {
      const r = await rig();
      const original = r.wakes.reserveWake.bind(r.wakes);
      r.wakes.reserveWake = async (...args: Parameters<typeof original>) => {
        const answer = await original(...args);
        if (what === 'unreadable') r.wakeState.unreadable();
        if (what === 'mark')
          await r.wakes.change('F1', 1, T0, entry => ({ ...entry, limitStopped: { at: T0, limit: 24 } }));
        if (what === 'abort') {
          const read = r.wakes.read.bind(r.wakes);
          r.wakes.read = async (...readArgs: Parameters<typeof read>) => {
            r.timer.abort('F1'); // the stop lands while the final check reads
            return await read(...readArgs);
          };
        }
        return answer;
      };
      await r.fire();
      expect(r.woke).toHaveLength(0);
    }
  });

  test('a first tick a fraction of a second before the row time is still retried', async () => {
    const r = await timerRig();
    r.script(() => ({ startedAtMs: r.time.clock.nowMs(), observation: quiet(r.time.clock, { text: 'ERROR boom' }) }));
    const watch = spec({ rules: [{ kind: 'contains', text: 'ERROR' }] });
    await r.store.start('owner', 'start-F1-0', {
      task: 'F1',
      spec: watch,
      stats: emptyStats(r.time.clock.now()), // the grid starts at T0 ...
      lead: LEAD,
      creator: 'owner',
      approvedDigest: bindingDigest({
        spec: watch,
        lead: LEAD,
        folder: r.folder.current,
        startedAt: T0 + 500,
        generation: 1,
      }),
      approvedBy: 'owner',
      startedAt: T0 + 500, // ... the row's own time is read a moment later
    });
    r.failWake();
    await r.fire();
    expect(await r.store.unsent(10, 0)).toHaveLength(1);
    r.restoreWake();
    await r.fire();
    expect(r.woke).toHaveLength(1);
  });

  test('an already loaded batch is never paired with a replacement start', async () => {
    const r = await rig();
    r.failWake();
    await r.fire();
    const loaded = await r.store.unsent(10, 0);
    expect(loaded).toHaveLength(1);
    const row = await r.store.get('F1');
    await r.store.finish('F1', row!, 'stopped', row!.stats, undefined);
    r.time.advance(HOUR);
    await r.start('F1', spec({ rules: [{ kind: 'contains', text: 'ERROR' }] }), true, 1); // a new, approved start
    r.store.unsent = async () => loaded; // the batch was read before the replacement
    r.restoreWake();
    await r.fire();
    // The replacement start's own check may wake (it is approved and sees ERROR); the OLD wake is never sent under it.
    expect(r.woke.map(wake => wake.sendId)).not.toContain(loaded[0]?.sendId);
  });

  test('a stop that lands during the checks of a retry sends nothing', async () => {
    const r = await rig();
    r.failWake();
    await r.fire();
    r.restoreWake();
    const read = r.wakes.read.bind(r.wakes);
    r.wakes.read = async (...args: Parameters<typeof read>) => {
      r.timer.abort('F1');
      return await read(...args);
    };
    await r.timer.tick();
    expect(r.woke).toHaveLength(0);
  });

  test('an owed wake of an earlier start is never sent under a new start that waits for approval', async () => {
    const r = await rig();
    r.failWake();
    await r.fire();
    const row = await r.store.get('F1');
    await r.store.finish('F1', row!, 'stopped', row!.stats, undefined);
    r.time.advance(HOUR);
    await r.start('F1', spec({ rules: [{ kind: 'contains', text: 'ERROR' }] }), false, 1);
    r.restoreWake();
    await r.fire();
    expect(r.woke).toHaveLength(0);
  });
});

describe('tidying up', () => {
  test('a start that slipped in after the active list was taken keeps its fresh entry', async () => {
    const r = await rig();
    const stale = new Map([['F1', 1]]); // the snapshot, taken before F2 started
    await r.wakes.begin({ task: 'F2', generation: 1, nowMs: T0, limit: 48, endFilled: false });
    await r.wakes.prune(stale, T0 + 1000);
    expect(r.wakeState.now()?.watches.F2?.limit).toBe(48);
  });

  const entry = {
    generation: 1,
    limit: 48,
    endFilled: true as const,
    reported: 'rule-hit: x',
    wakes: [{ at: T0, tick: T0 }],
  };

  test('an entry of a watch that is no longer active goes once its stamps are older than 24 hours; limit, reason and end do not keep it', async () => {
    const r = await rig();
    await r.wakes.change('F2', 1, T0, () => entry);
    expect(r.wakeState.now()?.watches.F2).toBeDefined();
    await r.wakes.prune(new Map([['F1', 1]]), T0 + HOUR); // F2 is not active, its stamp is young: kept
    expect(r.wakeState.now()?.watches.F2).toBeDefined();
    await r.wakes.prune(new Map([['F1', 1]]), T0 + 25 * HOUR);
    expect(r.wakeState.now()?.watches.F2).toBeUndefined();
  });

  test('an active watch keeps its limit however quiet it is, and a stop mark is never tidied away', async () => {
    const r = await rig();
    await r.wakes.change('F1', 1, T0, e => ({ ...e, limit: 48 }));
    await r.wakes.change('F3', 1, T0, e => ({ ...e, limitStopped: { at: T0, limit: 24 } }));
    await r.wakes.prune(new Map([['F1', 1]]), T0 + 30 * 24 * HOUR);
    expect(r.wakeState.now()?.watches.F1?.limit).toBe(48);
    expect(r.wakeState.now()?.watches.F3?.limitStopped).toBeDefined();
  });
});

/**
 * The service half of the wake limit: a new watch always has an end (7 days when none was given, and it says so), the limit is
 * kept in the wake file and never in the stored spec (the build before must still parse every row), a changed limit is part of what
 * is approved, and a watch the limit stopped starts again only by a person.
 */
import { describe, expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import { epochMs, instantFromEpochMs } from '@ferretry/std';
import { DEFAULT_MAX_WAKES_PER_DAY, DEFAULT_WATCH_DAYS } from '../../contract/index.ts';
import type { Asker } from '../../daemon/lib/watch/approval.ts';
import { WatchService } from '../../daemon/lib/watch/service.ts';
import { spec, T0, timerRig } from '../support/watch-rig.ts';

const OWNER: Asker = {
  caller: { kind: 'owner' },
  governance: { governed: true, decide: () => ({ allowed: true, refusal: 'granted' }) } as never,
};
const FERRET: Asker = { caller: { kind: 'ferret', ferret: 'fy-lead' }, governance: undefined };

async function rig() {
  const r = await timerRig();
  const service = new WatchService({
    store: r.store,
    clock: r.time.clock,
    github: undefined,
    resolveFerret: async () => ({ kind: 'ferret', id: 'fy-lead' as never }),
    folderOf: r.folderOf,
    abort: () => undefined,
    started: () => undefined,
    wakes: r.wakes,
  });
  return { ...r, service };
}

const refusal = async (promise: Promise<unknown>): Promise<ApiError> => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
};

describe('a watch always has an end', () => {
  test('without one it gets 7 days, and the row says so with the date', async () => {
    const r = await rig();
    const row = await r.service.start(OWNER, 'req-1', 'F1', { spec: spec({ window: 'forever' }) });
    expect(row.spec.window).not.toBe('forever');
    const until = row.spec.window === 'forever' ? 0 : epochMs(row.spec.window.until);
    expect(until).toBe(T0 + DEFAULT_WATCH_DAYS * 24 * 60 * 60 * 1000);
    expect(row.notes.join(' ')).toContain('No end was given');
    expect(row.sentence).toContain('until');
    expect(row.wakeLimit).toBe(DEFAULT_MAX_WAKES_PER_DAY);
  });

  test('an end that was given is kept and nothing is said about it', async () => {
    const r = await rig();
    const until = instantFromEpochMs(T0 + 3 * 24 * 60 * 60 * 1000);
    const row = await r.service.start(OWNER, 'req-1', 'F1', { spec: spec({ window: { until } }) });
    expect(row.spec.window).toEqual({ until });
    expect(row.notes).toEqual([]);
  });
});

describe('the limit is kept in the wake file, never in the stored spec', () => {
  test('a limit named at the start shows on the row and is not a key of spec_json or stats_json', async () => {
    const r = await rig();
    const row = await r.service.start(OWNER, 'req-1', 'F1', { spec: spec(), maxWakesPerDay: 6 });
    expect(row.wakeLimit).toBe(6);
    expect(row.sentence).toContain('at most 6 times a day');
    expect(row.approval).toBe('approved');
    const stored = r.db.rows<{ spec_json: string; stats_json: string }>(
      "SELECT spec_json, stats_json FROM watches WHERE task = 'F1'",
    )[0]!;
    expect(stored.spec_json).not.toContain('maxWakes');
    expect(stored.stats_json).not.toContain('imit');
    expect(r.wakeState.now()?.watches.F1?.limit).toBe(6);
  });

  test('the default is kept as nothing, so it never touches a digest', async () => {
    const r = await rig();
    await r.service.start(OWNER, 'req-1', 'F1', { spec: spec(), maxWakesPerDay: DEFAULT_MAX_WAKES_PER_DAY });
    expect(r.wakeState.now()?.watches.F1?.limit).toBeUndefined();
  });
});

describe('a limit he changed is part of what he approves', () => {
  test('approving with a new limit keeps the watch approved and shows the new limit; the digest he read must be the current one', async () => {
    const r = await rig();
    const started = await r.service.start(FERRET, 'req-1', 'F1', { spec: spec() });
    expect(started.approval).toBe('pending');
    const approved = await r.service.approve(OWNER, 'req-2', 'F1', { digest: started.digest, maxWakesPerDay: 48 });
    expect(approved.approval).toBe('approved');
    expect(approved.wakeLimit).toBe(48);
    expect(approved.digest).not.toBe(started.digest);
    const stale = await refusal(
      r.service.approve(OWNER, 'req-3', 'F1', { digest: started.digest, maxWakesPerDay: 96 }),
    );
    expect(stale.status).toBe(409);
    expect((await r.service.show('F1')).wakeLimit).toBe(48);
  });

  test('a limit written into the file after the approval needs a new yes: the watch shows as waiting', async () => {
    const r = await rig();
    await r.service.start(OWNER, 'req-1', 'F1', { spec: spec() });
    await r.wakes.change('F1', 1, T0, entry => ({ ...entry, limit: 500 }));
    expect((await r.service.show('F1')).approval).toBe('pending');
  });
});

describe('approving commits exactly what was compared', () => {
  test('the folder changes while the file is written: the approval does not hold for the new folder', async () => {
    const r = await rig();
    const started = await r.service.start(FERRET, 'req-1', 'F1', { spec: spec() });
    const original = r.wakes.change.bind(r.wakes);
    r.wakes.change = async (...args: Parameters<typeof original>) => {
      r.folder.current = '/another-folder';
      return await original(...args);
    };
    await r.service.approve(OWNER, 'req-2', 'F1', { digest: started.digest, maxWakesPerDay: 48 });
    expect((await r.service.show('F1')).approval).toBe('pending'); // approved for the folder he read, not the one it is now
    expect((await r.service.show('F1')).wakeLimit).toBe(48);
  });
});

describe('a write that fails shows on the row', () => {
  test('the file reads but cannot be written: the row says it cannot be read or written, and no wake is reserved; it clears when a write works', async () => {
    const r = await rig();
    await r.service.start(OWNER, 'req-1', 'F1', { spec: spec() });
    r.wakeState.unwritable();
    const door = await r.wakes.reserveWake({
      task: 'F1',
      generation: 1,
      nowMs: T0,
      tick: T0,
      reported: undefined,
      setReported: false,
    });
    expect(door.kind).toBe('unavailable');
    expect((await r.service.show('F1')).notes.join(' ')).toContain('cannot be read or written');
    r.wakeState.writable();
    await r.wakes.change('F1', 1, T0, entry => entry);
    expect((await r.service.show('F1')).notes.join(' ')).not.toContain('cannot be read or written');
  });
});

describe('the write warning clears only when a write really goes through', () => {
  test('a refused change (no write at all) does not clear it', async () => {
    const r = await rig();
    await r.service.start(OWNER, 'req-1', 'F1', { spec: spec() });
    r.wakeState.unwritable();
    await r.wakes.reserveWake({
      task: 'F1',
      generation: 1,
      nowMs: T0,
      tick: T0,
      reported: undefined,
      setReported: false,
    });
    // Another start holds the entry (a newer generation): the change returns the file as it is, and the port writes nothing.
    await r.wakes.reserveWake({
      task: 'F1',
      generation: 0,
      nowMs: T0,
      tick: T0,
      reported: undefined,
      setReported: false,
    });
    expect((await r.service.show('F1')).notes.join(' ')).toContain('cannot be read or written');
  });
});

describe('a watch the limit stopped starts again only by a person', () => {
  test("a ferret's start is refused; the owner's is not, and starts a new, empty count", async () => {
    const r = await rig();
    await r.service.start(OWNER, 'req-1', 'F1', { spec: spec() });
    await r.wakes.change('F1', 1, T0, entry => ({ ...entry, limitStopped: { at: T0, limit: 24 } }));
    await r.service.stop({ kind: 'owner' }, 'F1');
    const refused = await refusal(r.service.start(FERRET, 'req-2', 'F1', { spec: spec() }));
    expect(refused.status).toBe(403);
    expect(refused.message).toContain('only the owner starts it again');
    const again = await r.service.start(OWNER, 'req-3', 'F1', { spec: spec() });
    expect(again.state).toBe('active');
    expect(again.limitStopped).toBeUndefined();
  });
});

/**
 * A WATCH ITS FERRET STARTS FOR ITSELF BEGINS AT ONCE (owner, 28 Dec 2026, point 176), and only under its rules. Each row names the case: the starter is the lead on
 * its own task, its own mode runs any command unasked, the end is within 30 days, fewer than 5 are held, and nobody turned this task away. Anything else asks once.
 */
import { describe, expect, test } from 'bun:test';
import type { Asker } from '../../daemon/lib/watch/approval.ts';
import { WatchService } from '../../daemon/lib/watch/service.ts';
import type { GithubReader } from '../../daemon/lib/watch/probes.ts';
import type { WatchStore } from '../../daemon/lib/watch/store.ts';
import { quiet, spec, T0, timerRig } from '../support/watch-rig.ts';

const DAY = 24 * 60 * 60 * 1000;
const until = (days: number): string => new Date(T0 + days * DAY).toISOString();
const within = (days = 5) => spec({ window: { until: until(days) } });

const governance = { governed: true, decide: () => ({ allowed: false, refusal: 'no' }) } as never;
const FERRET: Asker = { caller: { kind: 'ferret', ferret: 'fy-lead' }, governance };
const OTHER: Asker = { caller: { kind: 'ferret', ferret: 'fy-other' }, governance };
const OWNER: Asker = {
  caller: { kind: 'owner' },
  governance: { governed: true, decide: () => ({ allowed: true, refusal: 'granted' }) } as never,
};

async function rig(
  options: { owned?: (task: string) => boolean; wrap?: (store: WatchStore) => WatchStore; github?: GithubReader } = {},
) {
  const r = await timerRig();
  const changed: string[] = [];
  const service = new WatchService({
    store: options.wrap?.(r.store) ?? r.store,
    clock: r.time.clock,
    github: options.github,
    resolveFerret: async () => ({ kind: 'ferret', id: 'fy-lead' as never }),
    folderOf: r.folderOf,
    leadMode: r.leadMode,
    taskIsOwnedBy: async task => options.owned?.(task) ?? true,
    abort: () => undefined,
    started: () => undefined,
    changed: task => void changed.push(task),
    taskEnd: r.taskEnd,
  });
  return { ...r, service, changed };
}

const standing = async (r: Awaited<ReturnType<typeof rig>>, task: string) => {
  const row = await r.store.get(task);
  return { approved: row?.approvedDigest !== null, by: row?.approvedBy ?? null };
};

describe('a ferret starts its own watch without a yes, under the rules', () => {
  test('the lead on its own task, a mode that runs anything, an end in 5 days: it begins at once, by itself', async () => {
    const r = await rig();
    await r.service.start(FERRET, 'q1', 'F1', { spec: within() });
    expect(await standing(r, 'F1')).toEqual({ approved: true, by: 'self' });
  });

  test('a person starting it is the owner’s yes as before', async () => {
    const r = await rig();
    await r.service.start(OWNER, 'q1', 'F1', { spec: spec() });
    expect(await standing(r, 'F1')).toEqual({ approved: true, by: 'owner' });
  });

  test('ANOTHER ferret starting a watch that wakes the lead asks the owner', async () => {
    const r = await rig();
    await r.service.start(OTHER, 'q1', 'F1', { spec: within() });
    expect(await standing(r, 'F1')).toEqual({ approved: false, by: null });
  });

  test('a stranger’s task asks the owner', async () => {
    const r = await rig({ owned: () => false });
    await r.service.start(FERRET, 'q1', 'F1', { spec: within() });
    expect(await standing(r, 'F1')).toEqual({ approved: false, by: null });
  });

  test('a mode that asks (Auto, read-only, unknown) asks the owner', async () => {
    const r = await rig();
    r.setMode('ask');
    await r.service.start(FERRET, 'q1', 'F1', { spec: within() });
    expect(await standing(r, 'F1')).toEqual({ approved: false, by: null });
  });

  test('no end takes one of 30 days and begins; what a person starts keeps none', async () => {
    const r = await rig();
    const started = await r.service.start(FERRET, 'q1', 'F1', { spec: spec() });
    expect(started.spec.window).toEqual({ until: until(30) as never });
    expect(await standing(r, 'F1')).toEqual({ approved: true, by: 'self' });
    expect((await r.service.start(OWNER, 'q2', 'F2', { spec: spec() })).spec.window).toBe('forever');
  });

  test('an end past 30 days asks; 30 days exactly begins', async () => {
    const r = await rig();
    await r.service.start(FERRET, 'q2', 'F2', { spec: within(31) });
    await r.service.start(FERRET, 'q3', 'F3', { spec: within(30) });
    expect(await standing(r, 'F2')).toEqual({ approved: false, by: null });
    expect(await standing(r, 'F3')).toEqual({ approved: true, by: 'self' });
  });

  test('the sixth watch asks, the fifth does not', async () => {
    const r = await rig();
    for (const n of [1, 2, 3, 4, 5]) await r.service.start(FERRET, `q${n}`, `F${n}`, { spec: within() });
    await r.service.start(FERRET, 'q6', 'F6', { spec: within() });
    expect((await standing(r, 'F5')).by).toBe('self');
    expect(await standing(r, 'F6')).toEqual({ approved: false, by: null });
  });

  test('two starts that both read 4 cannot both begin: the write itself holds the limit', async () => {
    const r = await rig({
      wrap: store => Object.assign(Object.create(store) as WatchStore, { countSelf: async () => 0 }),
    });
    for (const n of [1, 2, 3, 4, 5]) await r.service.start(FERRET, `q${n}`, `F${n}`, { spec: within() });
    await r.service.start(FERRET, 'q6', 'F6', { spec: within() });
    expect(await standing(r, 'F6')).toEqual({ approved: false, by: null });
  });

  test('a github probe, and a command that names gh, ask the owner', async () => {
    const r = await rig();
    await r.service.start(FERRET, 'q1', 'F1', { spec: within() });
    await r.service.start(FERRET, 'q2', 'F2', {
      spec: spec({
        probe: { kind: 'command', target: 'gh pr view 7 --json state', timeoutSec: 10 },
        window: { until: until(5) },
      }),
    });
    expect((await standing(r, 'F1')).by).toBe('self');
    expect(await standing(r, 'F2')).toEqual({ approved: false, by: null });
  });
});

describe('a person’s word stays the last word', () => {
  test('a person stops the watch and the ferret starts it again: it waits, once, and keeps waiting through a second start', async () => {
    const r = await rig();
    await r.service.start(FERRET, 'q1', 'F1', { spec: within() });
    await r.service.stop({ kind: 'owner' }, 'F1');
    await r.service.start(FERRET, 'q2', 'F1', { spec: within() });
    expect(await standing(r, 'F1')).toEqual({ approved: false, by: 'barred' });
    await r.service.stop(FERRET.caller, 'F1');
    await r.service.start(FERRET, 'q3', 'F1', { spec: within() });
    expect(await standing(r, 'F1')).toEqual({ approved: false, by: 'barred' });
  });

  test('a person’s yes lifts it: the owner approves, and a later start of the ferret begins again', async () => {
    const r = await rig();
    await r.service.start(FERRET, 'q1', 'F1', { spec: within() });
    await r.service.stop({ kind: 'owner' }, 'F1');
    await r.service.start(OWNER, 'q2', 'F1', { spec: within() });
    expect(await standing(r, 'F1')).toEqual({ approved: true, by: 'owner' });
    await r.service.stop(FERRET.caller, 'F1');
    await r.service.start(FERRET, 'q3', 'F1', { spec: within() });
    expect(await standing(r, 'F1')).toEqual({ approved: true, by: 'self' });
  });

  test('the ferret stops its own watch and starts it again: it runs', async () => {
    const r = await rig();
    await r.service.start(FERRET, 'q1', 'F1', { spec: within() });
    await r.service.stop(FERRET.caller, 'F1');
    await r.service.start(FERRET, 'q2', 'F1', { spec: within() });
    expect(await standing(r, 'F1')).toEqual({ approved: true, by: 'self' });
  });
});

describe('an older watch that waits starts by itself under the same rules', () => {
  test('one the lead started, with an end in 5 days: it starts, its question closes (changed), and a second pass says no', async () => {
    const r = await rig();
    await r.start('F1', within(), false, 0, 'self');
    expect(await r.service.startAlone('F1')).toBe(true);
    expect(await standing(r, 'F1')).toEqual({ approved: true, by: 'self' });
    expect(r.changed).toContain('F1');
    expect(await r.service.startAlone('F1')).toBe(false);
  });

  test('one another ferret or the owner started stays waiting', async () => {
    const r = await rig();
    await r.start('F1', within(), false);
    expect(await r.service.startAlone('F1')).toBe(false);
    expect(await standing(r, 'F1')).toEqual({ approved: false, by: null });
  });

  test('skip, then Auto, then skip: ONE question; the yes taken back is never given again by itself', async () => {
    const r = await rig();
    await r.start('F1', within(), true, 0, 'self');
    r.setMode('ask');
    await r.fire();
    expect(await standing(r, 'F1')).toEqual({ approved: false, by: 'barred' });
    r.setMode('free');
    expect(await r.service.startAlone('F1')).toBe(false);
    expect(await standing(r, 'F1')).toEqual({ approved: false, by: 'barred' });
    expect(r.ran).toEqual([]);
  });

  test('a person who turned the question away bars the watch', async () => {
    const r = await rig();
    await r.start('F1', within(), false, 0, 'self');
    await r.service.turnedAway('F1');
    expect(await r.service.startAlone('F1')).toBe(false);
  });
});

describe('the watch is looked at again before every check', () => {
  test('a mode that became stricter takes the yes back: no check, one question, no message', async () => {
    const r = await rig();
    await r.start('F1', within(), true, 0, 'self');
    await r.fire();
    expect(r.ran).toEqual(['F1']);
    r.setMode('ask');
    r.time.advance(60_000);
    await r.fire();
    expect(r.ran).toEqual(['F1']);
    expect((await r.store.get('F1'))?.approvedDigest).toBeNull();
  });

  test('a mode that is NOT KNOWN just now (a late harness) takes nothing back: no check this time, nothing written, and it goes on when it is known', async () => {
    const r = await rig();
    await r.start('F1', within(), true, 0, 'self');
    r.setMode('unknown');
    await r.fire();
    expect(r.ran).toEqual([]);
    expect(await standing(r, 'F1')).toEqual({ approved: true, by: 'self' });
    r.setMode('free');
    r.time.advance(60_000);
    await r.fire();
    expect(r.ran).toEqual(['F1']);
  });

  test('the yes a PERSON gave stays theirs when the mode gets stricter', async () => {
    const r = await rig();
    await r.start('F1', within(), true, 0, 'owner');
    r.setMode('ask');
    await r.fire();
    expect(r.ran).toEqual(['F1']);
  });

  test('a ferret somebody stopped ends its watch for good: nothing runs, nobody is woken', async () => {
    const r = await rig();
    await r.start('F1', within(), true, 0, 'self');
    r.setAlive('ended');
    await r.fire();
    expect(r.ran).toEqual([]);
    expect(r.woke).toEqual([]);
    expect((await r.store.get('F1'))?.state).toBe('stopped');
  });

  for (const cause of ['waiting', 'unknown'] as const)
    test(`a ferret that is ${cause} (a crash, a computer restart, records not loaded): the watch stays, nothing runs`, async () => {
      const r = await rig();
      await r.start('F1', within(), true, 0, 'self');
      r.setAlive(cause);
      await r.fire();
      expect(r.ran).toEqual([]);
      expect((await r.store.get('F1'))?.state).toBe('active');
      r.setAlive('alive');
      r.time.advance(60_000);
      await r.fire();
      expect(r.ran).toEqual(['F1']);
    });

  test('a ferret that ended while the check ran is not woken', async () => {
    const r = await rig();
    await r.start('F1', within(), true, 0, 'self');
    r.script(() => ({
      startedAtMs: r.time.clock.nowMs(),
      observation: quiet(r.time.clock, { text: 'ERROR boom', fingerprint: 'e1' }),
    }));
    const hold = r.holdProbe();
    await r.timer.tick();
    r.setAlive('ended');
    hold.release();
    await r.timer.settled();
    expect(r.woke).toEqual([]);
  });

  test('a quiet window of a watch its ferret started proves nothing', async () => {
    const r = await rig();
    await r.start('F1', within(1), true, 0, 'self');
    const row = await r.store.get('F1');
    expect(row?.approvedBy).toBe('self');
  });
});

describe('ten messages a day are the ferret’s, and a new start does not clear them', () => {
  test('told, stopped by the ferret, started again: the day’s count stays', async () => {
    const r = await rig();
    await r.start('F1', within(), true, 0, 'self');
    r.script(() => ({
      startedAtMs: r.time.clock.nowMs(),
      observation: quiet(r.time.clock, { text: 'ERROR boom', fingerprint: 'e1' }),
    }));
    await r.fire();
    expect(r.woke).toHaveLength(1);
    expect(await r.store.toldBySelf('fy-lead', T0 - DAY)).toBe(1);
    await r.service.stop(FERRET.caller, 'F1');
    await r.service.start(FERRET, 'q2', 'F1', { spec: within() });
    expect(await r.store.toldBySelf('fy-lead', T0 - DAY)).toBe(1);
  });
});

const PR = { kind: 'github', target: 'acme/oak#12', timeoutSec: 10 };
const reader = (own: boolean, refuse = false): GithubReader => ({
  read: async () => ({ ok: true, value: { text: 'state: passed' } }),
  own: async () => own,
  refusal: async () => (refuse ? 'only the project’s own repository can be watched' : undefined),
});

describe('the checks of a pull request of the project start at once', () => {
  test('a github watch on the project’s own repository begins at once', async () => {
    const r = await rig({ github: reader(true) });
    r.setMode('free');
    await r.service.start(FERRET, 'q1', 'F1', {
      spec: spec({ probe: PR, rules: [{ kind: 'contains', text: 'state: passed' }], window: { until: until(2) } }),
    });
    expect(await standing(r, 'F1')).toEqual({ approved: true, by: 'self' });
  });

  test('another repository, or a setting that does not say On, or a read that cannot be proved, asks the owner', async () => {
    const r = await rig({ github: reader(false) });
    await r.service.start(FERRET, 'q1', 'F1', {
      spec: spec({ probe: PR, rules: [{ kind: 'contains', text: 'state: passed' }], window: { until: until(2) } }),
    });
    expect(await standing(r, 'F1')).toEqual({ approved: false, by: null });
  });

  test('a command that names gh waits, and the answer says in one line how to start the same look at once', async () => {
    const r = await rig();
    const row = await r.service.start(FERRET, 'q1', 'F1', {
      spec: spec({
        probe: { kind: 'command', target: 'gh pr checks 12', timeoutSec: 10 },
        window: { until: until(2) },
      }),
    });
    expect(row.approval).toBe('pending');
    expect(row.note).toContain('--probe github --target owner/repo#12');
    const plain = await r.service.start(FERRET, 'q2', 'F2', { spec: within() });
    expect(plain.note).toBeUndefined();
  });
});

describe('a github watch that can never be read is refused at the start, and nobody is asked', () => {
  test('another repository: a sentence, nothing stored', async () => {
    const r = await rig({ github: reader(false, true) });
    let said = '';
    try {
      await r.service.start(FERRET, 'q1', 'F1', {
        spec: spec({ probe: PR, rules: [{ kind: 'contains', text: 'state: passed' }], window: { until: until(2) } }),
      });
    } catch (error) {
      said = (error as Error).message;
    }
    expect(said).toContain('only the project');
    expect(await r.store.get('F1')).toBeUndefined();
  });
});

describe('what is told and checked about a watch that began on its own', () => {
  test('a yes that is stale by the time it is written begins nothing: the watch stays waiting', async () => {
    const r = await rig({
      wrap: store => Object.assign(Object.create(store) as WatchStore, { approve: async () => 'stale' as const }),
    });
    r.setMode('ask');
    await r.service.start(FERRET, 'q1', 'F1', { spec: within() });
    r.setMode('free');
    expect(await r.service.startAlone('F1')).toBe(false);
    expect(await standing(r, 'F1')).toEqual({ approved: false, by: null });
  });

  test('the quiet line is raised only for watches that stand approved on their own: not a person’s yes, not a waiting one', async () => {
    const r = await rig();
    await r.service.start(FERRET, 'q1', 'F1', { spec: within() });
    await r.service.start(OWNER, 'q2', 'F2', { spec: within() });
    r.setMode('ask');
    await r.service.start(FERRET, 'q3', 'F3', { spec: within() });
    const told = await r.service.startedAlone();
    expect(told.map(each => each.task)).toEqual(['F1']);
    expect(told[0]).toMatchObject({ alone: true, approval: 'approved', command: spec().probe.target });
  });

  test('a check about to launch is dropped when its lead is not alive or its mode no longer runs unasked, and goes on otherwise', async () => {
    const r = await rig();
    await r.service.start(FERRET, 'q1', 'F1', { spec: within() });
    const row = (await r.store.get('F1'))!;
    const approved = {
      task: 'F1',
      spec: row.spec,
      lead: row.lead,
      folder: r.folderOf()!,
      generation: row.generation,
      alone: true,
    } as never;
    expect(await r.timer.stillApproved(approved, r.folderOf()!)).toBe('free');
    r.setAlive('waiting');
    expect(await r.timer.stillApproved(approved, r.folderOf()!)).toBe(false);
    r.setAlive('alive');
    r.setMode('ask');
    expect(await r.timer.stillApproved(approved, r.folderOf()!)).toBe(false);
  });
});

describe('a github watch with no reader to ask', () => {
  test('is told so at the start and nothing is stored', async () => {
    const r = await rig();
    let said = '';
    try {
      await r.service.start(FERRET, 'q1', 'F1', {
        spec: spec({ probe: PR, rules: [{ kind: 'contains', text: 'state: passed' }], window: { until: until(2) } }),
      });
    } catch (error) {
      said = (error as Error).message;
    }
    expect(said).toContain('pulls checks reader');
    expect(await r.store.get('F1')).toBeUndefined();
  });
});

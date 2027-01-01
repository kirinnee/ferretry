/**
 * A WATCH SIMPLY STARTS. Nobody is asked: a ferret starts one that wakes itself or a ferret below it and runs as the ferret it wakes, on its own task or a task of a ferret
 * below it (a lead, a ferret that no other started, on any task of its project), whatever runtime it has, however long it runs, however many it holds, and whatever
 * the words of the command say. What stays is not a yes: a task of nobody the ferret answers for is refused (a helper is told to ask its lead), a person's stop is a
 * stop, the lead's folder can be read, and a look through the person's GitHub account waits for the person's setting. A second start on a watched task replaces the watch.
 */
import { describe, expect, test } from 'bun:test';
import type { Asker } from '../../daemon/lib/watch/approval.ts';
import { WatchService } from '../../daemon/lib/watch/service.ts';
import type { GithubReader } from '../../daemon/lib/watch/probes.ts';
import type { WatchStore } from '../../daemon/lib/watch/store.ts';
import { requestDigest, SELF_CALLER } from '@ferretry/kernel/worker-db';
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
  options: {
    owned?: (task: string) => boolean | Promise<boolean>;
    wrap?: (store: WatchStore) => WatchStore;
    github?: GithubReader;
    /** Whose runtime has walls: everybody's, or these ferrets'. */
    walled?: boolean | readonly string[];
    /** The one ferret whose walls can not be read at a start. */
    unreadable?: string;
    /** The ferrets that no other ferret started; by default none. */
    leads?: readonly string[];
    /** `[above, below]` pairs: the first started the second, however far down. */
    above?: readonly (readonly [string, string])[];
    /** The ferret every start wakes (the one the name resolves to); `fy-lead` by default. */
    wakes?: string;
    /** The tasks of the starter's project, owned or not. */
    inProject?: (task: string) => boolean;
  } = {},
) {
  const r = await timerRig();
  const changed: string[] = [];
  const aborted: string[] = [];
  const service = new WatchService({
    store: options.wrap?.(r.store) ?? r.store,
    clock: r.time.clock,
    github: options.github,
    resolveFerret: async () => ({ kind: 'ferret', id: (options.wakes ?? 'fy-lead') as never }),
    folderOf: r.folderOf,
    leadMode: r.leadMode,
    taskIsOwnedBy: async task => (await options.owned?.(task)) ?? true,
    taskInProjectOf: async task => options.inProject?.(task) ?? false,
    lineage: {
      isLead: async ferret => options.leads?.includes(ferret) ?? false,
      below: async (ancestor, ferret) =>
        options.above?.some(([from, to]) => from === ancestor && to === ferret) ?? false,
    },
    abort: task => void aborted.push(task),
    started: () => undefined,
    walled: async ferret => {
      if (ferret === options.unreadable) return 'unknown' as const;
      return (typeof options.walled === 'object' ? options.walled.includes(ferret) : options.walled === true)
        ? ('walls' as const)
        : ('open' as const);
    },
    changed: task => void changed.push(task),
    taskEnd: r.taskEnd,
  });
  return { ...r, service, changed, aborted };
}

const standing = async (r: Awaited<ReturnType<typeof rig>>, task: string) => {
  const row = await r.store.get(task);
  return { approved: row?.approvedDigest !== null, by: row?.approvedBy ?? null };
};

describe('a watch simply starts: a ferret that starts its own is never asked', () => {
  test('the lead on its own task: it begins at once, by itself, with no end named', async () => {
    const r = await rig();
    const row = await r.service.start(FERRET, 'q1', 'F1', { spec: spec() });
    expect(await standing(r, 'F1')).toEqual({ approved: true, by: 'self' });
    expect(row.spec.window).toBe('forever');
    expect(row.approval).toBe('approved');
  });

  test('a person starting it is the owner’s as before', async () => {
    const r = await rig();
    await r.service.start(OWNER, 'q1', 'F1', { spec: spec() });
    expect(await standing(r, 'F1')).toEqual({ approved: true, by: 'owner' });
  });

  test('a person without the rights makes a watch that waits and never runs (the old yes, still there until the next piece)', async () => {
    const r = await rig();
    const limited: Asker = { caller: { kind: 'owner' }, governance };
    await r.service.start(limited, 'q1', 'F1', { spec: spec() });
    expect(await standing(r, 'F1')).toEqual({ approved: false, by: null });
  });

  test('a helper that wakes another ferret is refused in a sentence that tells it to ask its lead, and nothing is stored', async () => {
    const r = await rig();
    const error = await r.service.start(OTHER, 'q1', 'F1', { spec: within() }).catch((caught: Error) => caught);
    expect((error as Error).message).toContain('runs as the ferret it wakes');
    expect((error as Error).message).toContain('ask your lead');
    expect(await r.store.get('F1')).toBeUndefined();
  });

  test('a lead that wakes a ferret that is not below it is told to ask the owner, and nothing is stored', async () => {
    const r = await rig({ leads: ['fy-other'] });
    const error = await r.service.start(OTHER, 'q1', 'F1', { spec: within() }).catch((caught: Error) => caught);
    expect((error as Error).message).toContain('runs as the ferret it wakes');
    expect((error as Error).message).toContain('ask the owner');
    expect(await r.store.get('F1')).toBeUndefined();
  });

  test('a ferret may wake one that it started, however far down: the watch runs as that one', async () => {
    const r = await rig({ above: [['fy-other', 'fy-lead']] });
    const row = await r.service.start(OTHER, 'q1', 'F1', { spec: within() });
    expect(await standing(r, 'F1')).toEqual({ approved: true, by: 'self' });
    expect(row.lead).toBe('fy-lead');
    expect(row.creator).toBe('fy-other');
  });

  test('a stranger’s task is refused in a sentence that tells a helper to ask its lead, and nothing is stored', async () => {
    const r = await rig({ owned: () => false });
    await expect(r.service.start(FERRET, 'q1', 'F1', { spec: within() })).rejects.toThrow(
      'ask your lead to start a watch on it',
    );
    expect(await r.store.get('F1')).toBeUndefined();
  });

  test('a task of a ferret below it counts as its own (the Board’s answer is the question)', async () => {
    const r = await rig({ owned: task => task === 'F2' });
    await r.service.start(FERRET, 'q1', 'F2', { spec: within() });
    expect(await standing(r, 'F2')).toEqual({ approved: true, by: 'self' });
    await expect(r.service.start(FERRET, 'q2', 'F3', { spec: within() })).rejects.toThrow(
      'ask your lead to start a watch on it',
    );
  });

  test('a lead starts a watch on any task of its project, owned by it or not', async () => {
    const r = await rig({ owned: () => false, leads: ['fy-lead'], inProject: task => task === 'F4' });
    await r.service.start(FERRET, 'q1', 'F4', { spec: within() });
    expect(await standing(r, 'F4')).toEqual({ approved: true, by: 'self' });
  });

  test('a lead is refused a task of another project, in a sentence that names the project and not its lead', async () => {
    const r = await rig({ owned: () => false, leads: ['fy-lead'], inProject: () => false });
    const error = await r.service.start(FERRET, 'q1', 'F5', { spec: within() }).catch((caught: Error) => caught);
    expect((error as Error).message).toContain('not a task of your project');
    expect((error as Error).message).not.toContain('ask your lead');
    expect(await r.store.get('F5')).toBeUndefined();
  });

  test('a helper is refused a task of its project that is not its own: it is told to ask its lead', async () => {
    const r = await rig({ owned: () => false, inProject: () => true });
    await expect(r.service.start(FERRET, 'q1', 'F4', { spec: within() })).rejects.toThrow('ask your lead');
    expect(await r.store.get('F4')).toBeUndefined();
  });

  test('a runtime that asks before each command (Auto, read-only, unknown) changes nothing here: its own runtime asked when it typed fy watch start', async () => {
    const r = await rig();
    for (const mode of ['ask', 'unknown'] as const) {
      r.setMode(mode);
      await r.service.start(FERRET, `q-${mode}`, `F-${mode}`, { spec: spec() });
      expect(await standing(r, `F-${mode}`)).toEqual({ approved: true, by: 'self' });
    }
  });

  test('any end begins: none, in 5 days, in a year; and what a person starts keeps none', async () => {
    const r = await rig();
    await r.service.start(FERRET, 'q1', 'F1', { spec: within(5) });
    await r.service.start(FERRET, 'q2', 'F2', { spec: within(365) });
    await r.service.start(FERRET, 'q3', 'F3', { spec: spec() });
    for (const task of ['F1', 'F2', 'F3']) expect(await standing(r, task)).toEqual({ approved: true, by: 'self' });
    expect((await r.service.show('F3')).spec.window).toBe('forever');
  });

  test('any number begins: the twelfth is no different from the first', async () => {
    const r = await rig();
    for (let n = 1; n <= 12; n += 1)
      await r.service.start(FERRET, `q${String(n)}`, `F${String(n)}`, { spec: within() });
    for (let n = 1; n <= 12; n += 1) expect(await standing(r, `F${String(n)}`)).toEqual({ approved: true, by: 'self' });
  });

  test('a command that names gh begins like any other: the check runs with a closed GitHub login, so the words find none', async () => {
    const r = await rig();
    const row = await r.service.start(FERRET, 'q1', 'F1', {
      spec: spec({
        probe: { kind: 'command', target: 'gh pr view 7 --json state', timeoutSec: 10 },
        window: { until: until(5) },
      }),
    });
    expect(await standing(r, 'F1')).toEqual({ approved: true, by: 'self' });
    expect(row.note).toBeUndefined();
  });

  test('a lead whose folder cannot be read starts nothing for a ferret: a sentence, nothing stored', async () => {
    const r = await rig();
    r.folder.current = undefined;
    await expect(r.service.start(FERRET, 'q1', 'F1', { spec: spec() })).rejects.toThrow('folder cannot be read');
    expect(await r.store.get('F1')).toBeUndefined();
  });
});

describe('a person’s word stays the last word', () => {
  test('a person stops the watch and the ferret starts it again: refused in a sentence, as many times as it asks', async () => {
    const r = await rig();
    await r.service.start(FERRET, 'q1', 'F1', { spec: within() });
    await r.service.stop({ kind: 'owner' }, 'F1');
    await expect(r.service.start(FERRET, 'q2', 'F1', { spec: within() })).rejects.toThrow(
      'only the owner starts it again',
    );
    await expect(r.service.start(FERRET, 'q3', 'F1', { spec: within() })).rejects.toThrow(
      'only the owner starts it again',
    );
    expect((await r.store.get('F1'))?.state).toBe('stopped');
  });

  test('a person starting it again lifts the bar, and a later start of the ferret begins again', async () => {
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

describe('an older watch that waits is left alone, and the ferret that needs it simply starts it anew', () => {
  test('its question stands: the timer passes, nothing runs, nobody is told, and it still waits', async () => {
    const r = await rig();
    await r.start('F1', within(), false, 0, 'self');
    await r.fire();
    expect(r.ran).toEqual([]);
    expect(r.woke).toEqual([]);
    expect(await standing(r, 'F1')).toEqual({ approved: false, by: null });
    expect((await r.store.get('F1'))?.state).toBe('active');
  });

  test('the ferret starts the task anew: the old row and its question go in the same write, and the new watch runs', async () => {
    const r = await rig();
    await r.start('F1', within(), false, 0, 'self');
    const before = (await r.store.get('F1'))!;
    await r.service.start(FERRET, 'q9', 'F1', { spec: within() });
    const after = (await r.store.get('F1'))!;
    expect(after.state).toBe('active');
    expect(after.generation).toBe(before.generation + 1);
    expect(after.approvedBy).toBe('self');
    expect(after.approvedDigest).not.toBeNull();
    await r.fire();
    expect(r.ran).toEqual(['F1']);
  });

  test('a watch that already runs is replaced by a second start, which says so in one line', async () => {
    const r = await rig();
    await r.service.start(FERRET, 'q1', 'F1', { spec: within() });
    r.script(() => ({
      startedAtMs: r.time.clock.nowMs(),
      observation: quiet(r.time.clock, { text: 'ERROR boom', fingerprint: 'e1' }),
    }));
    await r.fire();
    const before = (await r.store.get('F1'))!;
    expect(await r.store.recent('F1', 5)).toHaveLength(1);
    const row = await r.service.start(FERRET, 'q2', 'F1', { spec: within(3) });
    const after = (await r.store.get('F1'))!;
    expect(after.generation).toBe(before.generation + 1);
    expect(after.state).toBe('active');
    expect(after.approvedBy).toBe('self');
    expect(await r.store.recent('F1', 5)).toEqual([]);
    expect(r.aborted).toEqual(['F1']);
    expect(row.note).toContain('replaced by this one');
    expect(row.note?.split('\n')).toHaveLength(1);
    expect(await r.store.countActive()).toBe(1);
  });

  test('a first start says nothing of a replacement', async () => {
    const r = await rig();
    const row = await r.service.start(FERRET, 'q1', 'F1', { spec: within() });
    expect(row.note).toBeUndefined();
    expect(r.aborted).toEqual([]);
  });

  test('the person replaces a watch of a ferret, and the ferret that wakes it replaces one a person started', async () => {
    const r = await rig();
    await r.service.start(FERRET, 'q1', 'F1', { spec: within() });
    await r.service.start(OWNER, 'q2', 'F1', { spec: within() });
    expect(await standing(r, 'F1')).toEqual({ approved: true, by: 'owner' });
    await r.service.start(FERRET, 'q3', 'F1', { spec: within() });
    expect(await standing(r, 'F1')).toEqual({ approved: true, by: 'self' });
  });

  test('a ferret that has nothing to do with the watch on a task does not take its place: the old sentence stands', async () => {
    const r = await rig({ wakes: 'fy-other' });
    // A person started it for fy-lead; fy-other wakes itself, started none of it and stands above nobody.
    await r.start('F1', within(), true, 0, 'self');
    await expect(r.service.start(OTHER, 'q2', 'F1', { spec: within() })).rejects.toThrow('already watched');
    expect((await r.store.get('F1'))?.creator).toBe('fy-lead');
    expect(r.aborted).toEqual([]);
  });

  test('a ferret above the one a watch wakes takes its place', async () => {
    const r = await rig({ above: [['fy-other', 'fy-lead']] });
    await r.start('F1', within(), true, 0, 'self');
    await r.service.start(OTHER, 'q2', 'F1', { spec: within() });
    expect((await r.store.get('F1'))?.creator).toBe('fy-other');
  });

  test('a start on a task that is watched adds none to the count of watches', async () => {
    const r = await rig();
    for (let n = 1; n <= 200; n += 1) await r.start(`T${String(n)}`, within(), true, 0, 'self');
    await r.service.start(FERRET, 'q1', 'T7', { spec: within() });
    await expect(r.service.start(FERRET, 'q2', 'T201', { spec: within() })).rejects.toThrow(
      'already holds 200 watches',
    );
  });

  test('a person who turned the question away bars it: the ferret’s start is refused', async () => {
    const r = await rig();
    await r.start('F1', within(), false, 0, 'self');
    await r.service.turnedAway('F1');
    await r.service.stop(FERRET.caller, 'F1');
    await expect(r.service.start(FERRET, 'q2', 'F1', { spec: within() })).rejects.toThrow(
      'only the owner starts it again',
    );
  });

  test('a row an older build barred when a mode changed, and then his stop or his No: it stays barred, he can start it', async () => {
    const r = await rig();
    await r.start('F1', within(), true, 0, 'self');
    await r.db.mutate({
      request: {
        caller: SELF_CALLER,
        requestId: 'withdraw:F1:1',
        digest: requestDigest({ op: 'withdraw' }),
        result: '{"ok":true}',
      },
      statements: [{ sql: "UPDATE watches SET approved_digest = NULL, approved_by = 'barred' WHERE task = 'F1'" }],
      changes: [{ entity: 'watch', id: 'F1', tombstone: false }],
    });
    await r.service.stop({ kind: 'owner' }, 'F1');
    await expect(r.service.start(FERRET, 'q2', 'F1', { spec: within() })).rejects.toThrow(
      'only the owner starts it again',
    );
    await r.service.start(OWNER, 'q3', 'F1', { spec: within() });
    expect(await standing(r, 'F1')).toEqual({ approved: true, by: 'owner' });
  });

  test('an older waiting watch of a walled ferret keeps its question, and nobody is told', async () => {
    const r = await rig({ walled: true });
    await r.start('F1', within(), false, 0, 'self');
    await r.fire();
    expect(r.woke).toEqual([]);
    expect(await standing(r, 'F1')).toEqual({ approved: false, by: null });
  });
});

describe('the watch is looked at again before every check', () => {
  test('a runtime that asks changes nothing for a command: the check runs, nothing is taken back', async () => {
    const r = await rig();
    await r.start('F1', within(), true, 0, 'self');
    await r.fire();
    expect(r.ran).toEqual(['F1']);
    r.setMode('ask');
    r.time.advance(60_000);
    await r.fire();
    expect(r.ran).toEqual(['F1', 'F1']);
    expect(await standing(r, 'F1')).toEqual({ approved: true, by: 'self' });
  });

  test('a mode that is NOT KNOWN just now changes nothing for a command either', async () => {
    const r = await rig();
    await r.start('F1', within(), true, 0, 'self');
    r.setMode('unknown');
    await r.fire();
    expect(r.ran).toEqual(['F1']);
    expect(await standing(r, 'F1')).toEqual({ approved: true, by: 'self' });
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

describe('a new start leaves no count behind', () => {
  test('told, stopped by the ferret, started again: the first finding of the new watch is a message', async () => {
    const r = await rig();
    await r.start('F1', within(), true, 0, 'self');
    r.script(() => ({
      startedAtMs: r.time.clock.nowMs(),
      observation: quiet(r.time.clock, { text: 'ERROR boom', fingerprint: 'e1' }),
    }));
    await r.fire();
    expect(r.woke).toHaveLength(1);
    await r.service.stop(FERRET.caller, 'F1');
    await r.service.start(FERRET, 'q2', 'F1', { spec: within() });
    await r.fire();
    expect(r.woke).toHaveLength(2);
  });
});

const PR = { kind: 'github', target: 'acme/oak#12', timeoutSec: 10 };
const reader = (refuse = false): GithubReader => ({
  read: async () => ({ ok: true, value: { text: 'state: passed' } }),
  refusal: async () => (refuse ? 'reading GitHub is off in the settings' : undefined),
});

const look = () =>
  spec({ probe: PR, rules: [{ kind: 'contains', text: 'state: passed' }], window: { until: until(2) } });

describe('the checks of a pull request start at once, while the person allows the look', () => {
  test('a github watch begins at once', async () => {
    const r = await rig({ github: reader() });
    r.setMode('free');
    await r.service.start(FERRET, 'q1', 'F1', { spec: look() });
    expect(await standing(r, 'F1')).toEqual({ approved: true, by: 'self' });
  });

  test('a repository of another project is not refused: the start is made and the person’s setting is the only question', async () => {
    const r = await rig({
      github: reader(),
    });
    r.setMode('free');
    await r.service.start(FERRET, 'q1', 'F1', {
      spec: spec({
        probe: { kind: 'github', target: 'acme/other-project#3', timeoutSec: 10 },
        rules: [{ kind: 'contains', text: 'state: passed' }],
        window: { until: until(2) },
      }),
    });
    expect(await standing(r, 'F1')).toEqual({ approved: true, by: 'self' });
  });

  test('a setting that does not say On is refused in a sentence, nothing stored', async () => {
    const r = await rig({ github: reader() });
    for (const mode of ['ask', 'unknown'] as const) {
      r.setMode(mode);
      await expect(r.service.start(FERRET, 'q1', 'F1', { spec: look() })).rejects.toThrow('setting for reading GitHub');
    }
    expect(await r.store.get('F1')).toBeUndefined();
  });

  test('a look that the setting stops later ENDS: stopped, and its ferret is told once why, with the command that starts it anew', async () => {
    const r = await rig({ github: reader() });
    await r.start('F1', look(), true, 0, 'self');
    r.setMode('ask');
    await r.fire();
    expect(r.ran).toEqual([]);
    expect((await r.store.get('F1'))?.state).toBe('stopped');
    expect(r.woke).toHaveLength(1);
    expect(r.woke[0]?.message).toContain('ask the owner to switch it on');
    expect(r.woke[0]?.message).toContain('fy watch start F1');
    r.time.advance(60_000);
    await r.fire();
    expect(r.woke).toHaveLength(1);
  });

  test('a setting that cannot be read just now ends nothing: no check this time, and it goes on when it can be read', async () => {
    const r = await rig({ github: reader() });
    await r.start('F1', look(), true, 0, 'self');
    r.setMode('unknown');
    await r.fire();
    expect(r.ran).toEqual([]);
    expect((await r.store.get('F1'))?.state).toBe('active');
    expect(r.woke).toEqual([]);
  });
});

describe('a github watch that can never be read is refused at the start, and nobody is asked', () => {
  test('reading switched off: a sentence, nothing stored', async () => {
    const r = await rig({ github: reader(true) });
    let said = '';
    try {
      await r.service.start(FERRET, 'q1', 'F1', {
        spec: spec({ probe: PR, rules: [{ kind: 'contains', text: 'state: passed' }], window: { until: until(2) } }),
      });
    } catch (error) {
      said = (error as Error).message;
    }
    expect(said).toContain('reading GitHub is off');
    expect(await r.store.get('F1')).toBeUndefined();
  });
});

describe('what is told and checked about a watch that began on its own', () => {
  test('a check about to launch is dropped when its lead is not alive, and goes on otherwise whatever its mode', async () => {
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
    expect(await r.timer.stillApproved(approved, r.folderOf()!)).toBe('free');
  });
});

describe('a watch that cannot run says so once, and ends', () => {
  test('the lead’s folder moved (a new worktree): the watch ends, its ferret is told ONCE with the command to start it anew, nothing runs', async () => {
    const r = await rig();
    await r.start('F1', within(), true, 0, 'self');
    await r.fire();
    expect(r.ran).toEqual(['F1']);
    r.folder.current = '/another-folder';
    r.time.advance(60_000);
    await r.fire();
    expect(r.ran).toEqual(['F1']);
    expect((await r.store.get('F1'))?.state).toBe('stopped');
    expect(r.woke).toHaveLength(1);
    expect(r.woke[0]?.message).toContain('start it anew for the new folder');
    expect(r.woke[0]?.message).toContain("fy watch start F1 --probe 'command'");
    r.time.advance(60_000);
    await r.fire();
    expect(r.woke).toHaveLength(1);
  });

  test('a ferret whose runtime now has walls: its command is ended once and told, a look goes on', async () => {
    const r = await rig();
    await r.start('F1', within(), true, 0, 'self');
    await r.fire();
    expect(r.ran).toEqual(['F1']);
    r.setWalls('walls');
    r.time.advance(60_000);
    await r.fire();
    expect(r.ran).toEqual(['F1']);
    expect((await r.store.get('F1'))?.state).toBe('stopped');
    expect(r.woke).toHaveLength(1);
    expect(r.woke[0]?.message).toContain('inside walls');
    expect(r.woke[0]?.message).toContain("fy watch start F1 --probe 'command'");
  });

  test('walls that cannot be read now are no check this time for a command: nothing runs, nothing is written, nobody is told', async () => {
    const r = await rig();
    await r.start('F1', within(), true, 0, 'self');
    r.setWalls('unknown');
    r.time.advance(60_000);
    await r.fire();
    expect(r.ran).toEqual([]);
    expect((await r.store.get('F1'))?.state).toBe('active');
    expect(r.woke).toEqual([]);
  });

  test('a line that was not taken leaves the watch standing, and the next pass tells it ONCE and ends it', async () => {
    const r = await rig();
    await r.start('F1', within(), true, 0, 'self');
    r.folder.current = '/another-folder';
    r.failWake();
    await r.fire();
    expect((await r.store.get('F1'))?.state).toBe('active');
    expect(r.woke).toEqual([]);
    r.restoreWake();
    r.time.advance(60_000);
    await r.fire();
    expect((await r.store.get('F1'))?.state).toBe('stopped');
    expect(r.woke).toHaveLength(1);
    expect(r.woke[0]?.message).toContain('start it anew');
    r.time.advance(60_000);
    await r.fire();
    expect(r.woke).toHaveLength(1);
  });

  test('the watch a person started is not ended by a moved folder: it waits for the person as before', async () => {
    const r = await rig();
    await r.start('F1', within(), true, 0, 'owner');
    r.folder.current = '/another-folder';
    await r.fire();
    expect((await r.store.get('F1'))?.state).toBe('active');
    expect(r.woke).toEqual([]);
  });
});

describe('only a person’s stop bars a ferret', () => {
  test('a stop by a person placed between the look and the write is not overrun: the write keeps the bar, and the ferret hears the sentence', async () => {
    let r!: Awaited<ReturnType<typeof rig>>;
    let stopOnce = false;
    r = await rig({
      owned: async () => {
        if (stopOnce) {
          stopOnce = false;
          await r.store.bar('F1', (await r.store.get('F1'))!.generation);
        }
        return true;
      },
    });
    await r.service.start(FERRET, 'q1', 'F1', { spec: spec() });
    await r.service.stop(FERRET.caller, 'F1');
    stopOnce = true;
    await expect(r.service.start(FERRET, 'q2', 'F1', { spec: spec() })).rejects.toThrow(
      'only the owner starts it again',
    );
    const row = (await r.store.get('F1'))!;
    expect([row.state, row.approvedBy]).toEqual(['stopped', 'barred']);
    r.time.advance(60_000);
    await r.fire();
    expect(r.ran).toEqual([]);
  });

  test('a row that never had a yes (waiting from before, or stopped with none) does not hold the ferret back: its start begins, through the real store', async () => {
    const r = await rig();
    await r.start('F1', within(), false, 0, 'self');
    await r.service.start(FERRET, 'q1', 'F1', { spec: within() });
    expect(await standing(r, 'F1')).toEqual({ approved: true, by: 'self' });
    await r.service.stop(FERRET.caller, 'F1');
    await r.start('F2', within(), false, 0, 'self');
    await r.service.stop(FERRET.caller, 'F2');
    expect((await r.store.get('F2'))?.state).toBe('stopped');
    expect((await r.store.get('F2'))?.approvedBy).toBeNull();
    await r.service.start(FERRET, 'q2', 'F2', { spec: within() });
    expect(await standing(r, 'F2')).toEqual({ approved: true, by: 'self' });
  });

  test('a start that waits for a yes (a device that may only ask) over a barred row goes in as waiting, and the bar stays', async () => {
    const r = await rig();
    await r.service.start(FERRET, 'q1', 'F1', { spec: within() });
    await r.service.stop({ kind: 'owner' }, 'F1');
    const limited: Asker = { caller: { kind: 'owner' }, governance };
    const row = await r.service.start(limited, 'q2', 'F1', { spec: within() });
    expect(row.state).toBe('active');
    expect(row.approval).toBe('pending');
    expect(await standing(r, 'F1')).toEqual({ approved: false, by: 'barred' });
    await expect(r.service.start(FERRET, 'q3', 'F1', { spec: within() })).rejects.toThrow(
      'only the owner starts it again',
    );
  });

  test('a look at GitHub that began alone is read again at each check: the person’s setting allows it, or it is not read', async () => {
    const r = await rig();
    await r.start('F1', spec({ probe: { kind: 'github', target: 'acme/oak#12', timeoutSec: 10 } }), true, 0, 'self');
    const row = (await r.store.get('F1'))!;
    const approved = {
      task: 'F1',
      spec: row.spec,
      lead: row.lead,
      folder: r.folderOf()!,
      generation: row.generation,
      alone: true,
    } as never;
    r.setMode('free');
    expect(await r.timer.stillApproved(approved, r.folderOf()!)).toBe('free');
    r.setMode('ask');
    expect(await r.timer.stillApproved(approved, r.folderOf()!)).toBe(false);
  });

  test('a person’s stop bars it, as before', async () => {
    const r = await rig();
    await r.service.start(FERRET, 'q1', 'F1', { spec: within() });
    await r.service.stop({ kind: 'owner' }, 'F1');
    await expect(r.service.start(FERRET, 'q2', 'F1', { spec: within() })).rejects.toThrow(
      'only the owner starts it again',
    );
  });

  test('the ferret stops its own watch and starts it again: it runs', async () => {
    const r = await rig();
    await r.service.start(FERRET, 'q1', 'F1', { spec: within() });
    await r.service.stop(FERRET.caller, 'F1');
    await r.service.start(FERRET, 'q2', 'F1', { spec: within() });
    expect(await standing(r, 'F1')).toEqual({ approved: true, by: 'self' });
  });
});

describe('a runtime with walls keeps the question of today until the check runs inside them', () => {
  test('a ferret whose runtime has walls starts a watch that WAITS for the owner; one without walls starts at once', async () => {
    const walled = await rig({ walled: true });
    await walled.service.start(FERRET, 'q1', 'F1', { spec: within() });
    expect(await standing(walled, 'F1')).toEqual({ approved: false, by: null });
    const open = await rig({ walled: false });
    await open.service.start(FERRET, 'q1', 'F1', { spec: within() });
    expect(await standing(open, 'F1')).toEqual({ approved: true, by: 'self' });
  });
});

describe('a watch that wakes a ferret below its starter runs behind the walls of both', () => {
  const above = [['fy-other', 'fy-lead']] as const;
  test('a starter with walls gets no command run through an open ferret: it waits as its own would, and a look starts', async () => {
    for (const walled of [['fy-other'], ['fy-lead']]) {
      const r = await rig({ above, walled });
      await r.service.start(OTHER, 'q1', 'F1', { spec: within() });
      expect(await standing(r, 'F1')).toEqual({ approved: false, by: null });
    }
    const open = await rig({ above, walled: [] });
    await open.service.start(OTHER, 'q1', 'F1', { spec: within() });
    expect(await standing(open, 'F1')).toEqual({ approved: true, by: 'self' });
  });

  test('walls the starter got after the start hold too: the command is not run any more', async () => {
    const r = await rig({ above });
    await r.service.start(OTHER, 'q1', 'F1', { spec: within() });
    r.setWalls('walls', 'fy-other');
    const row = await r.store.get('F1');
    await r.fire();
    r.time.advance(within().everySec * 1000);
    await r.fire();
    expect(row?.lead).toBe('fy-lead');
    expect(r.ran).toEqual([]);
    // The one it wakes reads whose runtime it is, and never that it is its own.
    const said = r.woke.map(each => each.message).join('\n');
    expect(said).toContain('the runtime of the ferret that started it asks inside walls now');
    expect(said).not.toContain('your runtime');
  });

  test('a starter that can not be read any more, deleted or renamed, never leaves the watch standing without a look', async () => {
    const r = await rig({ above });
    await r.service.start(OTHER, 'q1', 'F1', { spec: within() });
    r.setWalls('unknown', 'fy-other');
    for (let hour = 0; hour < 5; hour += 1) {
      r.time.advance(60 * 60_000);
      await r.fire();
    }
    expect(r.ran.length).toBeGreaterThanOrEqual(5);
    expect((await r.store.get('F1'))?.state).toBe('active');
  });

  for (const [kind, target] of [
    ['file', 'logs/shop.txt'],
    ['http', 'https://example.com/shop'],
  ] as const)
    test(`a look (${kind}) stays a look while its starter has walls or can not be read: it is never read without bounds`, async () => {
      const r = await rig({ above, walled: ['fy-other'] });
      await r.service.start(OTHER, 'q1', 'F1', {
        spec: { ...within(), probe: { kind, target, timeoutSec: 10 } } as never,
      });
      const row = (await r.store.get('F1'))!;
      expect(row.approvedBy).toBe('self');
      const folder = r.folderOf()!;
      const approved = { task: 'F1', spec: row.spec, lead: row.lead, folder, generation: row.generation } as never;
      const stands = async (walls: 'walls' | 'unknown' | 'open') => {
        r.setWalls(walls, 'fy-other');
        return await r.timer.stillApproved(approved, folder);
      };
      expect([await stands('walls'), await stands('unknown'), await stands('open')]).toEqual(['look', 'look', 'free']);
    });

  test('at the start a starter that can not be read waits for the yes, and so does a check while the one it wakes can not be read', async () => {
    const r = await rig({ above, unreadable: 'fy-other' });
    await r.service.start(OTHER, 'q1', 'F1', { spec: within() });
    expect(await standing(r, 'F1')).toEqual({ approved: false, by: null });
    const woken = await rig({ above });
    await woken.service.start(OTHER, 'q1', 'F1', { spec: within() });
    woken.setWalls('unknown', 'fy-lead');
    woken.time.advance(60 * 60_000);
    await woken.fire();
    expect(woken.ran).toEqual([]);
  });
});

describe('a new watch that would wait for a yes never takes the place of one that runs', () => {
  test('the running one stays, with a sentence that says how to go on; a waiting one is replaced as before', async () => {
    const walled: string[] = [];
    const r = await rig({ walled });
    await r.service.start(FERRET, 'q1', 'F1', { spec: within() });
    const running = await r.store.get('F1');
    walled.push('fy-lead');
    await expect(r.service.start(FERRET, 'q2', 'F1', { spec: within() })).rejects.toThrow('the one that runs stays');
    expect(await r.store.get('F1')).toEqual(running);
    expect(r.aborted).toEqual([]);

    await r.service.start(FERRET, 'q3', 'F2', { spec: within() });
    const again = await r.service.start(FERRET, 'q4', 'F2', { spec: within() });
    expect(again.note).toContain('is replaced by this one');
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

import { describe, expect, test } from 'bun:test';
import { NO_FACTS, type Task } from '../../../contract/index.ts';
import { startAuthorityRefusal } from '../../../daemon/lib/work/start-authority.ts';
import { boardCaller } from '../../../daemon/routes/http.ts';
import { NOW } from '../../support/board.ts';
import { APPROVED_SPEC, workTask } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const LIMITED = { kind: 'owner', via: 'limited-device' } as const;
const OWNER = { kind: 'owner' } as const;
const FERRET = { kind: 'ferret', name: 'lanie', ferret: 'lanie-1' } as const;
const DAEMON = { kind: 'daemon' } as const;

/** A task whose history is these events, oldest first. */
const history = (...events: { actor: unknown; type: string; to?: string }[]): Task =>
  ({
    ...workTask({ kind: 'find-out', triage: triage() }),
    id: 'F1',
    history: events.map((event, index) => ({ seq: index + 1, at: NOW, laneId: 'x', ...event })),
  }) as never;

/** Why the scheduler starts nobody on it; `others`: the tasks it can read besides. */
const refusalOf = async (task: Task, ...others: readonly Task[]) =>
  await startAuthorityRefusal(task, async id => others.find(each => each.id === id));

describe('who may lead the scheduler to start a ferret (E6h item 6)', () => {
  test('the owner, a ferret and the daemon acting for a ferret may: a task they moved into work is started', async () => {
    for (const actor of [OWNER, { kind: 'owner', via: 'admin-token' }, FERRET, { kind: 'daemon', ferret: 'lanie-1' }]) {
      expect(await refusalOf(history({ actor, type: 'staged', to: 'work' }))).toBeUndefined();
    }
  });

  test('a device that holds only fleet.use is recorded as a limited device, and the task it moved into work is not started', async () => {
    const refusal = await refusalOf(history({ actor: LIMITED, type: 'staged', to: 'work' }));
    expect(refusal).toContain('fleet.configure');
  });

  test('a capacity resume by the daemon never launders the move of a limited device', async () => {
    const task = history(
      { actor: LIMITED, type: 'staged', to: 'work' },
      { actor: DAEMON, type: 'staged', to: 'stalled' },
      { actor: DAEMON, type: 'staged', to: 'work' },
    );
    expect(await refusalOf(task)).toContain('fleet.configure');
  });

  test('a later move by someone entitled stands: the owner moving it again makes it startable', async () => {
    const task = history({ actor: LIMITED, type: 'staged', to: 'work' }, { actor: OWNER, type: 'staged', to: 'work' });
    expect(await refusalOf(task)).toBeUndefined();
  });

  test('a task with no move into work reads its triage record, then its creation; one with neither is unattributable and waits', async () => {
    expect(await refusalOf(history({ actor: LIMITED, type: 'triaged' }))).toContain('fleet.configure');
    expect(await refusalOf(history({ actor: OWNER, type: 'created' }))).toBeUndefined();
    expect(await refusalOf(history({ actor: DAEMON, type: 'created' }))).toContain('nothing records who');
    expect(await refusalOf(history({ actor: OWNER, type: 'note' }))).toContain('nothing records who');
  });
});

describe('and there must be a yes to the work', () => {
  const moved = history({ actor: FERRET, type: 'staged', to: 'work' });
  const make = (work: Partial<Task['work']>, more: Partial<Task> = {}): Task => ({
    ...moved,
    ...more,
    work: { ...moved.work, kind: 'make', triage: triage({ size: 'medium' }), ...work },
  });

  test('a task its lead moved to work without one waits, and says what its lead can do', async () => {
    expect(await refusalOf(make({}))).toBe(
      'the owner has not said yes to its plan, so the Board starts nobody on it by itself (its lead may: fy new --task F1)',
    );
  });

  test('an approved plan, a tiny task and the owner’s own "no plan" are one', async () => {
    expect(await refusalOf(make({ spec: APPROVED_SPEC }))).toBeUndefined();
    expect(await refusalOf(make({ triage: triage({ size: 'tiny', quick: true }) }))).toBeUndefined();
    expect(await refusalOf(make({}, { facts: { ...NO_FACTS, leaveAt: NOW } }))).toBeUndefined();
  });

  test('stopping a harm is one, unless it is hard to undo; finding out and watching need none', async () => {
    const stops = (tags: readonly string[]) =>
      make({
        origin: { kind: 'mitigation', of: 'F9' },
        triage: triage({ risk: { level: 'low', tags } } as never),
      } as never);
    expect(await refusalOf(stops([]))).toBeUndefined();
    expect(await refusalOf(stops(['money']))).toContain('the owner has not said yes to its plan');
    for (const kind of ['find-out', 'watch'] as const) expect(await refusalOf(make({ kind }))).toBeUndefined();
  });

  test('a task nobody triaged has none: a lead may move it to work, and starts its ferrets itself', async () => {
    expect(await refusalOf(make({ triage: undefined, spec: undefined }))).toBe(
      'nobody triaged it, so the Board starts nobody on it by itself (its lead may: fy new --task F1)',
    );
  });

  test('a part stands on the yes of the task it is a part of, however many are between them', async () => {
    const part = (id: string, of: string, more: Partial<Task['work']> = {}) =>
      make(
        { origin: { kind: 'part', of }, triage: triage({ size: 'tiny', quick: true }), ...more } as never,
        { id } as never,
      );
    const [leaf, middle] = [part('F3', 'F2'), part('F2', 'F1')];
    expect(await refusalOf(leaf, middle, make({ spec: APPROVED_SPEC }))).toBeUndefined();
    expect(await refusalOf(leaf, middle, make({}))).toBe(
      'it is a part of &F1, and there the owner has not said yes to its plan, so the Board starts nobody on it by itself (its lead may: fy new --task F3)',
    );
    expect(await refusalOf(leaf, middle)).toContain('&F1, which it is a part of, cannot be read');
    expect(await refusalOf(leaf, part('F2', 'F3'))).toContain('&F3, which it is a part of, cannot be read');
    // The yes to the plan of a task that was put away, or joined into another one, went with it.
    const away = make({ spec: APPROVED_SPEC }, { dropped: { at: NOW, reason: 'joined' } } as never);
    expect(await refusalOf(leaf, middle, away)).toBe(
      '&F1, which it is a part of, was put away, so the Board starts nobody on it by itself (its lead may: fy new --task F3)',
    );
    // One with a yes of its own asks nobody above it.
    expect(await refusalOf(part('F3', 'F1', { spec: APPROVED_SPEC }), make({}))).toBeUndefined();
  });

  test('a yes to an act serves once: built and back at work, it needs a new one', async () => {
    const at = (second: number) => `2099-01-01T00:00:0${String(second)}.000Z`;
    const moves = (from: string, to: string, second: number, seq: number) =>
      ({ seq, at: at(second), actor: FERRET, type: 'staged', from, to, reason: null, lane: null }) as never;
    const act = make(
      { kind: 'act', spec: { ...APPROVED_SPEC, approved: { via: 'owner', at: at(1) } } as never },
      { history: [moves('spec', 'work', 2, 1), moves('work', 'built', 3, 2)] },
    );
    expect(await refusalOf(act)).toBeUndefined();
    expect(await refusalOf({ ...act, history: [...act.history, moves('built', 'work', 4, 3)] })).toBe(
      'the yes to it was used when it was built, and it went back since, so the Board starts nobody on it by itself (its lead may: fy new --task F1)',
    );
  });
});

describe('a paired device is recorded as limited only when Gate PROVES it lacks fleet.configure', () => {
  const device = (governance: unknown) =>
    boardCaller({ actor: 'device:d1', credential: { tokenClass: 'device' }, governance } as never);
  const governed = (allowed: boolean) => ({ governed: true, decide: () => ({ allowed, refusal: 'none' }) });

  test('a governed device with fleet.configure is the owner, one without it is a limited device', async () => {
    expect(device(governed(true))).toEqual({ kind: 'owner' });
    expect(device(governed(false))).toEqual({ kind: 'owner', via: 'limited-device' });
  });

  test('a caller Gate does not govern, or whose governance is unknown, is recorded as before', async () => {
    expect(device({ governed: false, decide: () => ({ allowed: false }) })).toEqual({ kind: 'owner' });
    expect(device(undefined)).toEqual({ kind: 'owner' });
  });

  test('the host admin token stays the admin token, whatever Gate says', async () => {
    const caller = boardCaller({ actor: 'admin-cli', credential: undefined, governance: governed(false) } as never);
    expect(caller).toEqual({ kind: 'owner', via: 'admin-token' });
  });
});

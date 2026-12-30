import { describe, expect, test } from 'bun:test';
import type { Task } from '../../../contract/index.ts';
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

describe('who may lead the scheduler to start a ferret (E6h item 6)', () => {
  test('the owner, a ferret and the daemon acting for a ferret may: a task they moved into work is started', () => {
    for (const actor of [OWNER, { kind: 'owner', via: 'admin-token' }, FERRET, { kind: 'daemon', ferret: 'lanie-1' }]) {
      expect(startAuthorityRefusal(history({ actor, type: 'staged', to: 'work' }))).toBeUndefined();
    }
  });

  test('a device that holds only fleet.use is recorded as a limited device, and the task it moved into work is not started', () => {
    const refusal = startAuthorityRefusal(history({ actor: LIMITED, type: 'staged', to: 'work' }));
    expect(refusal).toContain('fleet.configure');
  });

  test('a capacity resume by the daemon never launders the move of a limited device', () => {
    const task = history(
      { actor: LIMITED, type: 'staged', to: 'work' },
      { actor: DAEMON, type: 'staged', to: 'stalled' },
      { actor: DAEMON, type: 'staged', to: 'work' },
    );
    expect(startAuthorityRefusal(task)).toContain('fleet.configure');
  });

  test('a later move by someone entitled stands: the owner moving it again makes it startable', () => {
    const task = history({ actor: LIMITED, type: 'staged', to: 'work' }, { actor: OWNER, type: 'staged', to: 'work' });
    expect(startAuthorityRefusal(task)).toBeUndefined();
  });

  test('a task with no move into work reads its triage record, then its creation; one with neither is unattributable and waits', () => {
    expect(startAuthorityRefusal(history({ actor: LIMITED, type: 'triaged' }))).toContain('fleet.configure');
    expect(startAuthorityRefusal(history({ actor: OWNER, type: 'created' }))).toBeUndefined();
    expect(startAuthorityRefusal(history({ actor: DAEMON, type: 'created' }))).toContain('nothing records who');
    expect(startAuthorityRefusal(history({ actor: OWNER, type: 'note' }))).toContain('nothing records who');
  });
});

describe('and there must be a yes to the work', () => {
  const moved = history({ actor: FERRET, type: 'staged', to: 'work' });
  const make = (work: Partial<Task['work']>, more: Partial<Task> = {}): Task => ({
    ...moved,
    ...more,
    work: { ...moved.work, kind: 'make', triage: triage({ size: 'medium' }), ...work },
  });

  test('a task its lead moved to work without one waits, and says what its lead can do', () => {
    expect(startAuthorityRefusal(make({}))).toBe(
      'the owner has not said yes to its plan, so the Board starts nobody on it by itself (its lead may: fy new --task F1)',
    );
  });

  test('an approved plan, a tiny task and the owner’s own "no plan" are one', () => {
    expect(startAuthorityRefusal(make({ spec: APPROVED_SPEC }))).toBeUndefined();
    expect(startAuthorityRefusal(make({ triage: triage({ size: 'tiny', quick: true }) }))).toBeUndefined();
    expect(startAuthorityRefusal(make({}, { facts: { leaveAt: NOW } }))).toBeUndefined();
  });

  test('stopping a harm is one, unless it is hard to undo; finding out and watching need none', () => {
    const stops = (tags: readonly string[]) =>
      make({
        origin: { kind: 'mitigation', of: 'F9' },
        triage: triage({ risk: { level: 'low', tags } } as never),
      } as never);
    expect(startAuthorityRefusal(stops([]))).toBeUndefined();
    expect(startAuthorityRefusal(stops(['money']))).toContain('the owner has not said yes to its plan');
    for (const kind of ['find-out', 'watch'] as const) expect(startAuthorityRefusal(make({ kind }))).toBeUndefined();
  });

  test('a task nobody triaged has none: a lead may move it to work, and starts its ferrets itself', () => {
    expect(startAuthorityRefusal(make({ triage: undefined, spec: undefined }))).toBe(
      'nobody triaged it, so the Board starts nobody on it by itself (its lead may: fy new --task F1)',
    );
  });

  test('a yes to an act serves once: built and back at work, it needs a new one', () => {
    const at = (second: number) => `2099-01-01T00:00:0${String(second)}.000Z`;
    const moves = (from: string, to: string, second: number, seq: number) =>
      ({ seq, at: at(second), actor: FERRET, type: 'staged', from, to, reason: null, lane: null }) as never;
    const act = make(
      { kind: 'act', spec: { ...APPROVED_SPEC, approved: { via: 'owner', at: at(1) } } as never },
      { history: [moves('spec', 'work', 2, 1), moves('work', 'built', 3, 2)] },
    );
    expect(startAuthorityRefusal(act)).toBeUndefined();
    expect(startAuthorityRefusal({ ...act, history: [...act.history, moves('built', 'work', 4, 3)] })).toBe(
      'the yes to it was used when it was built, and it went back since, so the Board starts nobody on it by itself (its lead may: fy new --task F1)',
    );
  });
});

describe('a paired device is recorded as limited only when Gate PROVES it lacks fleet.configure', () => {
  const device = (governance: unknown) =>
    boardCaller({ actor: 'device:d1', credential: { tokenClass: 'device' }, governance } as never);
  const governed = (allowed: boolean) => ({ governed: true, decide: () => ({ allowed, refusal: 'none' }) });

  test('a governed device with fleet.configure is the owner, one without it is a limited device', () => {
    expect(device(governed(true))).toEqual({ kind: 'owner' });
    expect(device(governed(false))).toEqual({ kind: 'owner', via: 'limited-device' });
  });

  test('a caller Gate does not govern, or whose governance is unknown, is recorded as before', () => {
    expect(device({ governed: false, decide: () => ({ allowed: false }) })).toEqual({ kind: 'owner' });
    expect(device(undefined)).toEqual({ kind: 'owner' });
  });

  test('the host admin token stays the admin token, whatever Gate says', () => {
    const caller = boardCaller({ actor: 'admin-cli', credential: undefined, governance: governed(false) } as never);
    expect(caller).toEqual({ kind: 'owner', via: 'admin-token' });
  });
});

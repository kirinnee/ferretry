import { describe, expect, test } from 'bun:test';
import type { Task } from '../../../contract/index.ts';
import {
  NOT_STARTED_BY_ITSELF,
  startAuthorityRefusal,
  yesIsFromLimitedDevice,
} from '../../../daemon/lib/work/start-authority.ts';
import { boardCaller } from '../../../daemon/routes/http.ts';
import { NOW } from '../../support/board.ts';

const LIMITED = { kind: 'owner', via: 'limited-device' } as const;
const OWNER = { kind: 'owner' } as const;
const FERRET = { kind: 'ferret', name: 'lanie', ferret: 'lanie-1' } as const;
const DAEMON = { kind: 'daemon' } as const;

/** A task whose history is these events, oldest first. */
const history = (
  ...events: { actor: unknown; type: string; to?: string; version?: number }[]
): Pick<Task, 'history' | 'id'> =>
  ({
    id: 'F1',
    history: events.map((event, index) => ({ seq: index + 1, at: NOW, laneId: 'x', ...event })),
  }) as never;

/** The same, for a task whose spec stands at `version`. */
const historyAt = (version: number, ...events: Parameters<typeof history>): ReturnType<typeof history> =>
  ({ ...history(...events), work: { kind: 'make', stage: 'work', spec: { version } } }) as never;

describe('who may lead the scheduler to start a ferret (E6h item 6)', () => {
  test('the owner, a ferret and the daemon acting for a ferret may: a task they moved into work is started', () => {
    for (const actor of [OWNER, { kind: 'owner', via: 'admin-token' }, FERRET, { kind: 'daemon', ferret: 'lanie-1' }]) {
      expect(startAuthorityRefusal(history({ actor, type: 'staged', to: 'work' }))).toBeUndefined();
    }
  });

  test('a device that holds only fleet.use is recorded as a limited device, and the task it moved into work is not started', () => {
    const refusal = startAuthorityRefusal(history({ actor: LIMITED, type: 'staged', to: 'work' }));
    expect(refusal).toStartWith(NOT_STARTED_BY_ITSELF);
  });

  test('a capacity resume by the daemon never launders the move of a limited device', () => {
    const task = history(
      { actor: LIMITED, type: 'staged', to: 'work' },
      { actor: DAEMON, type: 'staged', to: 'stalled' },
      { actor: DAEMON, type: 'staged', to: 'work' },
    );
    expect(startAuthorityRefusal(task)).toStartWith(NOT_STARTED_BY_ITSELF);
  });

  test('a later move by someone entitled stands: the owner moving it again makes it startable', () => {
    const task = history({ actor: LIMITED, type: 'staged', to: 'work' }, { actor: OWNER, type: 'staged', to: 'work' });
    expect(startAuthorityRefusal(task)).toBeUndefined();
  });

  test('a task with no move into work reads its triage record, then its creation; one with neither is unattributable and waits', () => {
    expect(startAuthorityRefusal(history({ actor: LIMITED, type: 'triaged' }))).toStartWith(NOT_STARTED_BY_ITSELF);
    expect(startAuthorityRefusal(history({ actor: OWNER, type: 'created' }))).toBeUndefined();
    expect(startAuthorityRefusal(history({ actor: DAEMON, type: 'created' }))).toContain('nothing records who');
    expect(startAuthorityRefusal(history({ actor: OWNER, type: 'note' }))).toContain('nothing records who');
  });
});

describe('a plan approved by a limited device stays unstarted when the lead moves the task into work later', () => {
  test('a waiting task: the yes of a limited device, then the lead moves it into work: still not started', () => {
    const task = historyAt(
      1,
      { actor: OWNER, type: 'created' },
      { actor: LIMITED, type: 'spec-approved', version: 1 },
      { actor: FERRET, type: 'staged', to: 'work' },
    );
    expect(startAuthorityRefusal(task)).toStartWith(NOT_STARTED_BY_ITSELF);
  });

  test('a task with a Plans part: approved by a limited device (to plans), the lead moves it on to work: still not started', () => {
    const task = historyAt(
      1,
      { actor: OWNER, type: 'created' },
      { actor: LIMITED, type: 'spec-approved', version: 1 },
      { actor: LIMITED, type: 'staged', to: 'plans' },
      { actor: FERRET, type: 'staged', to: 'work' },
    );
    expect(startAuthorityRefusal(task)).toStartWith(NOT_STARTED_BY_ITSELF);
  });

  test('after a limited yes: a lead moving it later is refused; the owner from a full device moving it starts it; the owner from a limited device is refused; a move made BEFORE the yes does not count', () => {
    const yes = { actor: LIMITED, type: 'spec-approved', version: 1 };
    const move = (actor: unknown) => ({ actor, type: 'staged', to: 'work' });
    expect(startAuthorityRefusal(historyAt(1, yes, move(FERRET)))).toStartWith(NOT_STARTED_BY_ITSELF);
    expect(startAuthorityRefusal(historyAt(1, yes, move({ kind: 'daemon', ferret: 'lanie-1' })))).toStartWith(
      NOT_STARTED_BY_ITSELF,
    );
    expect(startAuthorityRefusal(historyAt(1, yes, move(OWNER)))).toBeUndefined();
    expect(startAuthorityRefusal(historyAt(1, yes, move({ kind: 'owner', via: 'admin-token' })))).toBeUndefined();
    expect(startAuthorityRefusal(historyAt(1, yes, move(LIMITED)))).toStartWith(NOT_STARTED_BY_ITSELF);
    expect(startAuthorityRefusal(historyAt(1, move(OWNER), yes))).toStartWith(NOT_STARTED_BY_ITSELF);
  });

  test('the words say why it waits, then what really helps: the owner moves it into work from a device that may start ferrets', () => {
    const refusal = startAuthorityRefusal(history({ actor: LIMITED, type: 'staged', to: 'work' }));
    expect(NOT_STARTED_BY_ITSELF).toStartWith('approved or moved from a device');
    expect(NOT_STARTED_BY_ITSELF).toEndWith('it does not start by itself');
    expect(NOT_STARTED_BY_ITSELF).not.toContain('fy task stage');
    expect(refusal).toStartWith(`${NOT_STARTED_BY_ITSELF}. The owner starts it by moving it into work`);
    expect(refusal).toContain('fy task stage <task> work');
    expect(refusal).toContain('`parked` first');
  });

  test('a plan whose yes is not among the events read reads as held, never as full; only a later move by the owner lifts it', () => {
    const approvedBy = { via: 'owner', at: NOW, by: 'owner' };
    const stands = (...events: Parameters<typeof history>): ReturnType<typeof history> =>
      ({
        ...history(...events),
        work: { kind: 'make', stage: 'work', spec: { version: 3, approved: approvedBy } },
      }) as never;
    const move = (actor: unknown) => ({ actor, type: 'staged', to: 'work' });
    // The newest events read are only moves and notes: the yes itself fell off.
    expect(yesIsFromLimitedDevice(stands(move(FERRET)))).toBe(true);
    // Its own words: the record of who approved is too old to be read, and the owner's way out is the same.
    const refusal = startAuthorityRefusal(stands(move(FERRET)));
    expect(refusal).toStartWith(
      'the record of who approved its plan is too old to be read here: it does not start by itself. The owner starts it',
    );
    expect(refusal).not.toContain('approved or moved from a device');
    expect(startAuthorityRefusal(stands(move(FERRET), move(OWNER)))).toBeUndefined();
    // A plan the lead approved, or one that needed no yes, is not held.
    for (const via of ['lead', 'none']) {
      const other = {
        ...stands(move(FERRET)),
        work: { kind: 'make', stage: 'work', spec: { version: 3, approved: { via, at: NOW } } },
      };
      expect(yesIsFromLimitedDevice(other as never)).toBe(false);
    }
  });

  test('the order of the events decides, by their number and not by who moved: a move before the yes does not lift it, one after does', () => {
    const yes = { actor: LIMITED, type: 'spec-approved', version: 1 };
    const move = (actor: unknown) => ({ actor, type: 'staged', to: 'work' });
    expect(yesIsFromLimitedDevice(historyAt(1, move(OWNER), yes))).toBe(true);
    expect(yesIsFromLimitedDevice(historyAt(1, move(OWNER), yes, move(FERRET)))).toBe(true);
    expect(yesIsFromLimitedDevice(historyAt(1, move(OWNER), yes, move(OWNER)))).toBe(false);
    // "More rounds" on a stopped task is the owner's move into work again, so it counts like any other.
    expect(yesIsFromLimitedDevice(historyAt(1, yes, move(DAEMON), move(OWNER)))).toBe(false);
  });

  test('the owner starting a ferret on the task (an assignment by the owner) lifts the hold too; a lead assigning it, or a limited device, does not', () => {
    const yes = { actor: LIMITED, type: 'spec-approved', version: 1 };
    const assign = (actor: unknown, extra: object = {}) => ({ actor, type: 'assigned', to: 'lanie-1', ...extra });
    expect(yesIsFromLimitedDevice(historyAt(1, yes, assign(OWNER)))).toBe(false);
    expect(yesIsFromLimitedDevice(historyAt(1, yes, assign({ kind: 'owner', via: 'admin-token' })))).toBe(false);
    expect(yesIsFromLimitedDevice(historyAt(1, yes, assign(FERRET)))).toBe(true);
    expect(yesIsFromLimitedDevice(historyAt(1, yes, assign(LIMITED)))).toBe(true);
    // An assignment before the yes does not count, and neither does one that only hands a task down.
    expect(yesIsFromLimitedDevice(historyAt(1, assign(OWNER), yes))).toBe(true);
    expect(yesIsFromLimitedDevice(historyAt(1, yes, assign(OWNER, { handedDown: true })))).toBe(true);
  });

  test('the usual case: a limited yes writes its own move into work too; the owner starting a ferret from a full device makes it startable, and a limited move after that holds it again', () => {
    const yes = { actor: LIMITED, type: 'spec-approved', version: 1 };
    const move = (actor: unknown) => ({ actor, type: 'staged', to: 'work' });
    const assign = (actor: unknown) => ({ actor, type: 'assigned', to: 'lanie-1' });
    expect(startAuthorityRefusal(historyAt(1, yes, move(LIMITED)))).toStartWith(NOT_STARTED_BY_ITSELF);
    expect(startAuthorityRefusal(historyAt(1, yes, move(LIMITED), assign(OWNER)))).toBeUndefined();
    expect(
      startAuthorityRefusal(historyAt(1, yes, move(LIMITED), assign({ kind: 'owner', via: 'admin-token' }))),
    ).toBeUndefined();
    expect(startAuthorityRefusal(historyAt(1, yes, move(LIMITED), assign(OWNER), move(LIMITED)))).toStartWith(
      NOT_STARTED_BY_ITSELF,
    );
    expect(startAuthorityRefusal(historyAt(1, yes, move(LIMITED), assign(FERRET)))).toStartWith(NOT_STARTED_BY_ITSELF);
  });

  test('the check the lead’s words use says the same: true for the limited yes of the version that stands, false for the others', () => {
    const limited = historyAt(1, { actor: LIMITED, type: 'spec-approved', version: 1 });
    const full = historyAt(1, { actor: OWNER, type: 'spec-approved', version: 1 });
    const older = historyAt(2, { actor: LIMITED, type: 'spec-approved', version: 1 });
    expect([yesIsFromLimitedDevice(limited), yesIsFromLimitedDevice(full), yesIsFromLimitedDevice(older)]).toEqual([
      true,
      false,
      false,
    ]);
  });

  test('the yes of a full device, or of the host, for the version that stands is not held back', () => {
    for (const actor of [OWNER, { kind: 'owner', via: 'admin-token' }]) {
      const task = historyAt(
        1,
        { actor: OWNER, type: 'created' },
        { actor, type: 'spec-approved', version: 1 },
        { actor: FERRET, type: 'staged', to: 'work' },
      );
      expect(startAuthorityRefusal(task)).toBeUndefined();
    }
  });

  test('only the version that stands counts: a limited yes to version 1, then version 2 approved by a full device', () => {
    const task = historyAt(
      2,
      { actor: OWNER, type: 'created' },
      { actor: LIMITED, type: 'spec-approved', version: 1 },
      { actor: OWNER, type: 'spec-approved', version: 2 },
      { actor: FERRET, type: 'staged', to: 'work' },
    );
    expect(startAuthorityRefusal(task)).toBeUndefined();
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

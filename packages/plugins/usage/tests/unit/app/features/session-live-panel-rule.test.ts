/** The live panel's rule as ONE table: what is added up, what is said, and when it is read again. Pure: no page, no read. */

import { describe, expect, it } from 'bun:test';
import type { CostSession, LiveCost } from '../../../../contract/index.ts';
import {
  childrenWords,
  readAgainMs,
  routeWithOwn,
  type SessionMoney,
  sessionMoney,
} from '../../../../app/features/analytics/session-live-money.ts';

const figure = { usdMicros: 0, calls: 0, unpricedCalls: 0 };
const windows = { '1h': figure, '24h': figure, '7d': figure };
const member = (id: string, state: string, micros: number | null): CostSession =>
  ({
    id,
    name: id,
    lead: 'root',
    login: null,
    state,
    status: micros === null ? 'pending' : 'read',
    windows,
    total: micros === null ? null : { usdMicros: micros, calls: 2, unpricedCalls: 0 },
  }) as CostSession;
const route = (members: readonly CostSession[]): LiveCost =>
  ({
    v: 1,
    computedAt: '2026-12-23T05:00:00.000Z',
    estimate: true,
    note: '',
    windows,
    sessions: members,
    leads: [],
    logins: [],
    models: [],
    coverage: { sessions: members.length, read: 0, partial: 0, pending: 0, unreadable: 0, omitted: 0, notAsked: 0 },
  }) as unknown as LiveCost;

/** Every row of nella's table: what the route says, what the tree gave, what stands there, and when it is read again. */
const money = (
  members: readonly CostSession[],
  own: { micros: number | null } | undefined,
  hints: {
    finalRows?: ReadonlyMap<string, number | null>;
    floorRows?: ReadonlySet<string>;
    oldRows?: ReadonlySet<string>;
    treeIncomplete?: boolean;
  } = {},
): SessionMoney => {
  const cost = routeWithOwn(route(members), 'root', own?.micros ?? null);
  const out = sessionMoney(cost, 'root', {
    ...(own !== undefined ? { own: { micros: own.micros, floor: false } } : {}),
    ...hints,
  });
  if (out === undefined) throw new Error('the page always has a ferret to add up');
  return out;
};

describe('the live panel rule', () => {
  it('everything answered, nothing missing: the exact sum, no word for no children', () => {
    const exact = money(
      [member('root', 'stopped', 2_700_000), member('kid', 'stopped', 1_000_000)],
      { micros: 2_700_000 },
      {
        finalRows: new Map([['kid', 1_800_000]]),
      },
    );
    expect([exact.totalMicros, exact.totalFloor, exact.children]).toEqual([4_500_000, false, 1]);
    expect(childrenWords(exact.children, exact.childrenPartial)).toBe('1 child');
    expect(childrenWords(0, false)).toBe('');
  });

  it('a child whose final row is only a floor makes the sum one, named by the route or not', () => {
    for (const members of [
      [member('root', 'stopped', 1_000_000), member('kid', 'stopped', 1)],
      [member('root', 'stopped', 1_000_000)],
    ]) {
      const floor = money(
        members,
        { micros: 1_000_000 },
        { finalRows: new Map([['kid', 2_000_000]]), floorRows: new Set(['kid']) },
      );
      expect([floor.totalMicros, floor.totalFloor]).toEqual([3_000_000, true]);
    }
  });

  it('a child not counted again yet costs what the route says; its old row stands only where the route has none', () => {
    const old = { finalRows: new Map([['kid', 4_000_000]]), oldRows: new Set(['kid']) };
    const named = money(
      [member('root', 'stopped', 1_000_000), member('kid', 'stopped', 2_000_000)],
      { micros: 1_000_000 },
      old,
    );
    expect([named.totalMicros, named.totalFloor]).toEqual([3_000_000, false]);
    const pending = money(
      [member('root', 'stopped', 1_000_000), member('kid', 'stopped', null)],
      { micros: 1_000_000 },
      old,
    );
    expect(pending.totalMicros).toBe(5_000_000);
  });

  it('the route answers WITHOUT this ferret (archived): its own row is put in its place, exact, nothing read again', () => {
    const archived = money([], { micros: 2_700_000 });
    expect([archived.totalMicros, archived.totalFloor, archived.running, archived.settling]).toEqual([
      2_700_000,
      false,
      false,
      false,
    ]);
    expect(
      readAgainMs({ running: archived.running, notCounted: archived.settling, failed: false }, 10_000),
    ).toBeUndefined();
  });

  it('the route answers without this ferret but names a child that still runs: at least, so far, read at the live pace', () => {
    const below = money([member('kid', 'working', 1_000_000)], { micros: 2_700_000 });
    expect([below.totalMicros, below.running]).toEqual([3_700_000, true]);
    expect(readAgainMs({ running: below.running, notCounted: below.settling, failed: false }, 10_000)).toBe(10_000);
  });

  it('a helper without a figure: at least, read again in 30 s', () => {
    const missing = money([member('root', 'stopped', 2_700_000), member('kid', 'stopped', null)], {
      micros: 2_700_000,
    });
    expect([missing.totalFloor, missing.unseen, missing.settling]).toEqual([true, 1, true]);
    expect(readAgainMs({ running: false, notCounted: missing.settling, failed: false }, 10_000)).toBe(30_000);
  });

  it('a cut tree: at least and N+ children, and it is NOT read again (a cut tree stays cut)', () => {
    const cut = money(
      [member('root', 'stopped', 2_700_000)],
      { micros: 2_700_000 },
      {
        finalRows: new Map([['kid', 1_800_000]]),
        treeIncomplete: true,
      },
    );
    expect([cut.totalFloor, cut.childrenPartial]).toEqual([true, true]);
    expect(childrenWords(cut.children, cut.childrenPartial)).toBe('1+ children'.replace('children', 'child'));
    expect(readAgainMs({ running: false, notCounted: cut.settling, failed: false }, 10_000)).toBeUndefined();
  });

  it('a failed read adds 30 s, and the shorter time wins', () => {
    expect(readAgainMs({ running: false, notCounted: false, failed: true }, 10_000)).toBe(30_000);
    expect(readAgainMs({ running: true, notCounted: true, failed: true }, 10_000)).toBe(10_000);
    expect(readAgainMs({ running: false, notCounted: false, failed: false }, 10_000)).toBeUndefined();
  });

  it('"0+ children" is never written', () => {
    expect(childrenWords(0, true)).toBe('');
    expect(childrenWords(3, true)).toBe('3+ children');
  });
});

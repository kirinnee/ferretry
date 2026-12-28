import { describe, expect, test } from 'bun:test';
import {
  canBeLonger,
  covers,
  type Grant,
  grantOf,
  leftWords,
  longerWithin,
  MAX_LONGER_MS,
  MAX_TIMES,
  take,
  type ToolCall,
  withdraw,
  withoutProject,
} from '../../contract/tool-acts/grants.ts';

const NOW = 1_800_000_000_000;
const call: ToolCall = {
  project: 'p1',
  tool: 'kubectl',
  install: 'work',
  kind: 'change',
  target: 'garden-prod/garden',
  ferret: 'f1',
};
const made = (scope: 'ferret' | 'project', longer: Parameters<typeof grantOf>[3], id = 'g1'): Grant => {
  const g = grantOf(id, call, scope, longer, NOW);
  if (g === undefined) throw new Error('no grant');
  return g;
};

describe('a yes is bound to the login it was given under', () => {
  test('another login does not cover the command, the same login does', () => {
    const call = {
      project: 'p',
      tool: 'kubectl',
      install: 'work',
      kind: 'change',
      target: 'c/n',
      ferret: 'f1',
      login: 'aaa',
    } as const;
    const grant = grantOf('g1', call, 'project', { times: 3 }, 1_000);
    expect(grant?.login).toBe('aaa');
    expect(covers(grant as Grant, call, 1_000)).toBe(true);
    expect(covers(grant as Grant, { ...call, login: 'bbb' }, 1_000)).toBe(false);
    const { login: _none, ...without } = call;
    expect(covers(grant as Grant, without, 1_000)).toBe(false);
  });
});

describe('a yes that lasts', () => {
  test('only looks and changes may last: keys, deletes and an unknown word are once only', () => {
    expect(canBeLonger('look')).toBe(true);
    expect(canBeLonger('change')).toBe(true);
    for (const kind of ['keys', 'delete', 'unknown'] as const) {
      expect(canBeLonger(kind)).toBe(false);
      expect(grantOf('g', { ...call, kind }, 'project', { times: 3 }, NOW)).toBeUndefined();
    }
  });

  test('a count or a time within the limits, no more', () => {
    expect(longerWithin({ times: 3 }, NOW)).toBe(true);
    expect(longerWithin({ times: 0 }, NOW)).toBe(false);
    expect(longerWithin({ times: MAX_TIMES + 1 }, NOW)).toBe(false);
    expect(longerWithin({ times: 1.5 }, NOW)).toBe(false);
    expect(longerWithin({ until: NOW + 3_600_000 }, NOW)).toBe(true);
    expect(longerWithin({ until: NOW - 1 }, NOW)).toBe(false);
    expect(longerWithin({ until: NOW + MAX_LONGER_MS + 1 }, NOW)).toBe(false);
  });

  test('it holds for the tool, install, project, kind and TARGET, and for this ferret or the project', () => {
    const grant = made('ferret', { times: 3 });
    expect(covers(grant, call, NOW)).toBe(true);
    expect(covers(grant, { ...call, target: 'garden-staging/garden' }, NOW)).toBe(false);
    expect(covers(grant, { ...call, target: 'garden-prod/other' }, NOW)).toBe(false);
    expect(covers(grant, { ...call, install: 'home' }, NOW)).toBe(false);
    expect(covers(grant, { ...call, project: 'p2' }, NOW)).toBe(false);
    expect(covers(grant, { ...call, tool: 'helm' }, NOW)).toBe(false);
    expect(covers(grant, { ...call, kind: 'look' }, NOW)).toBe(false);
    expect(covers(grant, { ...call, ferret: 'f2' }, NOW)).toBe(false);
    expect(covers(made('project', { times: 3 }), { ...call, ferret: 'f2' }, NOW)).toBe(true);
  });

  test('a time ends by the clock handed in', () => {
    const grant = made('ferret', { until: NOW + 1_000 });
    expect(covers(grant, call, NOW + 999)).toBe(true);
    expect(covers(grant, call, NOW + 1_000)).toBe(false);
  });

  test('a count is taken down at the start, one at a time, and the last one ends it', () => {
    let grants: readonly Grant[] = [made('ferret', { times: 2 })];
    const first = take(grants, call, NOW);
    expect(first.taken?.id).toBe('g1');
    grants = first.grants;
    expect(grants[0]?.left).toBe(1);
    const second = take(grants, call, NOW);
    expect(second.taken?.id).toBe('g1');
    expect(second.grants).toEqual([]);
    expect(take(second.grants, call, NOW).taken).toBeUndefined();
  });

  test('a time is not counted down, and a call nothing covers takes nothing', () => {
    const grants = [made('ferret', { until: NOW + 60_000 })];
    expect(take(grants, call, NOW).grants).toEqual(grants);
    expect(take(grants, call, NOW).taken?.id).toBe('g1');
    expect(take(grants, { ...call, target: 'x/y' }, NOW).taken).toBeUndefined();
  });

  test('ended grants are dropped, a grant is taken back by id, a project taken off ends its yes', () => {
    const old = made('ferret', { until: NOW + 10 }, 'old');
    const fresh = made('project', { times: 5 }, 'fresh');
    expect(take([old, fresh], call, NOW + 20).grants.map(g => g.id)).toEqual(['fresh']);
    expect(withdraw([old, fresh], 'old').map(g => g.id)).toEqual(['fresh']);
    expect(withoutProject([old, fresh], 'p1')).toEqual([]);
    expect(withoutProject([old, fresh], 'p2')).toHaveLength(2);
  });

  test('what is left is said in words', () => {
    expect(leftWords(made('ferret', { times: 3 }), () => '')).toBe('3 left');
    expect(leftWords(made('ferret', { until: NOW + 1 }), () => '4:30 PM')).toBe('until 4:30 PM');
  });
});

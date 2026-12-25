import { describe, expect, it } from 'bun:test';
import type { PrLink } from '../../../contract/index.ts';
import {
  ageLabel,
  taskSegments,
  fallbackFerretName,
  ferretNamer,
  headlinePr,
  peopleLabel,
  subsDone,
} from '../../../app/lib/board-present.ts';
import { boardTask } from './board-support.ts';

const SHA = 'a'.repeat(40);
const NOW = Date.parse('2026-08-01T10:04:00.000Z');
const names = ferretNamer(new Map([['mvuc7tsf-0c3d50df', 'denisha']]));

const pr = (extra: Partial<PrLink> = {}): PrLink => ({
  url: 'https://github.com/acme/app/pull/7',
  number: 7,
  repo: 'acme/app',
  state: 'open',
  draft: false,
  checks: 'none',
  mergedAt: null,
  mergeSha: null,
  releasedIn: null,
  polledAt: '2026-08-01T10:00:00.000Z',
  ...extra,
});

describe('a sleeping task on the card', () => {
  const snooze = {
    since: '2026-08-01T09:00:00.000Z',
    by: { kind: 'owner' },
    why: 'after the move',
    ends: [{ kind: 'merged', repo: 'o/r', number: 41 }, { kind: 'release' }, { kind: 'done', task: 'F9' }],
  };
  const drawn = (extra: Record<string, unknown> = {}) =>
    taskSegments(boardTask('F1', { badges: ['blocked'], work: { kind: 'make', stage: 'work', snooze }, ...extra }), {
      names,
      now: NOW,
      category: 'backlog',
      machine: null,
    }).filter(each => each.key === 'snooze' || each.key === 'blocked');

  it('says its line in place of a bare "blocked"', () => {
    expect(drawn().map(each => [each.key, each.text, each.title])).toEqual([
      ['snooze', 'Waits until pull request 41 is merged, or 2 more', 'You asked: after the move'],
    ]);
  });

  it('something else that holds it back is still said beside it', () => {
    expect(drawn({ blockedBy: [{ id: 'F2' }] }).map(each => each.key)).toEqual(['snooze', 'blocked']);
    const blocked = { on: 'external', reason: 'the vendor', since: '2026-08-01T09:00:00.000Z' };
    expect(drawn({ blocked }).map(each => each.key)).toEqual(['snooze', 'blocked']);
  });
});

const segment = (
  task: ReturnType<typeof boardTask>,
  key: string,
  category: Parameters<typeof taskSegments>[1]['category'] = 'active',
) => taskSegments(task, { names, now: NOW, category, machine: null }).find(entry => entry.key === key);

describe('ageLabel', () => {
  it('uses the coarsest unit that is at least one', () => {
    expect(ageLabel('2026-08-01T10:03:40.000Z', NOW)).toBe('now');
    expect(ageLabel('2026-08-01T10:00:00.000Z', NOW)).toBe('4m');
    expect(ageLabel('2026-08-01T08:00:00.000Z', NOW)).toBe('2h');
    expect(ageLabel('2026-07-29T10:00:00.000Z', NOW)).toBe('3d');
  });

  it('never goes negative and says nothing without a valid instant', () => {
    expect(ageLabel('2026-08-02T10:00:00.000Z', NOW)).toBe('now');
    expect(ageLabel(null, NOW)).toBeNull();
    expect(ageLabel('not a date', NOW)).toBeNull();
  });
});

describe('ferret names', () => {
  it('names a ferret by callsign, else the start of its id', () => {
    expect(names('mvuc7tsf-0c3d50df')).toBe('Denisha');
    expect(names('mvudnuly-ec442385')).toBe('mvudnuly');
    expect(fallbackFerretName('abcdefghijkl')).toBe('abcdefgh');
  });

  it('shows owner→assignee only when they differ', () => {
    expect(peopleLabel({ owner: 'mvuc7tsf-0c3d50df', assignee: null }, names)).toBe('Denisha');
    expect(peopleLabel({ owner: 'mvuc7tsf-0c3d50df', assignee: 'mvuc7tsf-0c3d50df' }, names)).toBe('Denisha');
    expect(peopleLabel({ owner: 'mvuc7tsf-0c3d50df', assignee: 'mvudnuly-ec442385' }, names)).toBe('Denisha→mvudnuly');
  });
});

describe('cardSegments', () => {
  it('words each liveness state', () => {
    const say = (extra: Record<string, unknown>) => {
      const found = segment(boardTask('F1', extra), 'activity', 'active');
      return `${found?.icon ?? '-'}:${found?.text}`;
    };
    const text = say;
    expect(text({ activity: 'active' })).toBe('active:4m');
    expect(text({ activity: 'active', lastTouchedAt: null })).toBe('active:active');
    expect(text({ activity: 'idle', lastTouchedAt: '2026-08-01T08:04:00.000Z' })).toBe('-:idle 2h');
    expect(text({ activity: 'idle', lastTouchedAt: null })).toBe('-:idle');
    expect(text({ activity: 'stale', lastTouchedAt: '2026-07-31T10:04:00.000Z' })).toBe('stale:stale 1d');
    expect(text({ activity: 'stale', lastTouchedAt: null })).toBe('stale:stale');
    expect(text({ activity: 'orphaned' })).toBe('orphaned:orphaned');
  });

  it('never words a card in the To test lane as stale or idle', () => {
    const found = segment(boardTask('F1', { activity: 'stale' }), 'activity', 'verify');
    expect([found?.icon, found?.text]).toEqual(['to-test', 'to test']);
  });

  it('marks a card that says how to test it, and a card in To test that does not', () => {
    const steps = boardTask('F1', { howToTest: '1. Open it' });
    expect(segment(steps, 'test')).toMatchObject({ text: 'How to test', icon: 'test-steps', optional: false });
    expect(segment(steps, 'test', 'verify')?.text).toBe('How to test');
    expect(segment(boardTask('F1'), 'test', 'verify')).toMatchObject({
      text: 'no test steps',
      tone: 'quiet',
      icon: null,
    });
    expect(segment(boardTask('F1'), 'test', 'active')).toBeUndefined();
    expect(segment(boardTask('F1', { howToTest: '  ' }), 'test', 'active')).toBeUndefined();
    const keys = (category: 'verify' | 'active') =>
      taskSegments(steps, { names, now: NOW, category, machine: null }).map(entry => entry.key);
    expect(keys('verify').slice(0, 4)).toEqual(['ref', 'kind', 'stage', 'test']);
    expect(keys('active').slice(0, 5)).toEqual(['ref', 'kind', 'stage', 'activity', 'test']);
  });

  it('draws the ref, the people and the machine only when there are several', () => {
    const task = boardTask('F412', { assignee: 'mvudnuly-ec442385' });
    const keys = taskSegments(task, { names, now: NOW, category: 'active', machine: 'laptop' }).map(entry => entry.key);
    expect(keys).toEqual(['ref', 'kind', 'stage', 'activity', 'people', 'machine']);
    expect(segment(task, 'ref')?.text).toBe('&F412');
    expect(segment(task, 'people')?.text).toBe('Denisha→mvudnuly');
    expect(segment(task, 'machine')).toBeUndefined();
  });

  it('orders the meta line by priority so a narrow card drops items from the right', () => {
    const task = boardTask('F1', {
      assignee: 'mvudnuly-ec442385',
      blockedBy: [{ id: 'F2' }],
      links: { prs: [pr()], branch: null, commits: [], docs: [] },
      rollup: {
        children: 1,
        byCategory: { backlog: 0, active: 1, shipped: 0, verify: 0, closed: 0 },
        active: 1,
        lastTouchedAt: null,
      },
      shippedIn: { version: '4.110.0', tag: 'v4.110.0', at: '2026-08-01T09:00:00.000Z' },
    });
    const keys = taskSegments(task, { names, now: NOW, category: 'active', machine: 'laptop' }).map(entry => entry.key);
    expect(keys).toEqual(['ref', 'kind', 'stage', 'activity', 'pr', 'blocked', 'subs', 'people', 'shipped', 'machine']);
  });

  it('words the headline PR by its checks', () => {
    const found = (extra: Partial<PrLink>) =>
      segment(boardTask('F1', { links: { prs: [pr(extra)], branch: null, commits: [], docs: [] } }), 'pr');
    const text = (extra: Partial<PrLink>) => found(extra)?.text;
    expect(found({ checks: 'passing' })?.icon).toBe('pr-pass');
    expect(found({ checks: 'failing' })?.icon).toBe('pr-fail');
    expect(found({ checks: 'pending' })?.icon).toBe('pr-pending');
    expect(found({ checks: 'none' })?.icon).toBeNull();
    expect(text({ checks: 'passing' })).toBe('PR');
    expect(text({ checks: 'none' })).toBe('PR');
    expect(found({ draft: true })?.icon).toBe('pr-draft');
    expect(found({ state: 'merged', mergedAt: '2026-08-01T09:00:00.000Z', mergeSha: SHA })?.icon).toBe('pr-merged');
    expect(found({ state: 'closed' })?.icon).toBe('pr-closed');
    expect(found({ state: 'merged', mergedAt: '2026-08-01T09:00:00.000Z', mergeSha: SHA })?.title).toContain('Merged');
  });

  it('says how many more PRs are linked and has none without any', () => {
    const task = boardTask('F1', {
      links: {
        prs: [pr(), pr({ number: 8, url: 'https://github.com/acme/app/pull/8' })],
        branch: null,
        commits: [],
        docs: [],
      },
    });
    expect(segment(task, 'pr')?.text).toBe('PR +1');
    expect(segment(boardTask('F2'), 'pr')).toBeUndefined();
  });

  it('says how far a card across several repos has got: "1/2 PRs", then "2/2"', () => {
    const zinc = pr({ repo: 'acme/zinc', number: 3, url: 'https://github.com/acme/zinc/pull/3' });
    const argon = pr({ repo: 'acme/argon', number: 4, url: 'https://github.com/acme/argon/pull/4' });
    const done = (link: PrLink): PrLink => ({
      ...link,
      state: 'merged',
      mergedAt: '2026-08-01T09:00:00.000Z',
      mergeSha: SHA,
    });
    const on = (prs: PrLink[]) =>
      segment(boardTask('F1', { links: { prs, branch: null, commits: [], docs: [] } }), 'pr');
    expect(on([done(zinc), argon])?.text).toBe('1/2 PRs');
    expect(on([done(zinc), done(argon)])?.text).toBe('2/2 PRs');
    expect(on([done(zinc), done(argon)])?.icon).toBe('pr-merged');
    // A PR given up on is no longer owed; two PRs in ONE repo stay the plain chip.
    expect(on([done(zinc), { ...argon, state: 'closed' }])?.text).toBe('1/1 PRs');
    expect(on([pr(), pr({ number: 8, url: 'https://github.com/acme/app/pull/8' })])?.text).toBe('PR +1');
  });

  it('draws blockers, sub-task progress and the release a card shipped in', () => {
    const task = boardTask('F1', {
      blockedBy: [{ id: 'F2' }, { id: 'F3' }],
      rollup: {
        children: 3,
        byCategory: { backlog: 0, active: 1, shipped: 0, verify: 0, closed: 2 },
        active: 1,
        lastTouchedAt: null,
      },
      shippedIn: { version: '4.110.0', tag: 'v4.110.0', at: '2026-08-01T09:00:00.000Z' },
    });
    expect(segment(task, 'blocked')?.text).toBe('2');
    expect(segment(task, 'blocked')?.icon).toBe('blocked');
    expect(segment(task, 'subs')?.text).toBe('2/3');
    expect(segment(task, 'subs')?.icon).toBe('subs');
    expect(segment(task, 'shipped')?.text).toBe('in 4.110.0');
    expect(subsDone(task)).toBe(2);
    const quiet = boardTask('F4', {
      rollup: {
        children: 2,
        byCategory: { backlog: 2, active: 0, shipped: 0, verify: 0, closed: 0 },
        active: 0,
        lastTouchedAt: null,
      },
    });
    expect(segment(quiet, 'subs')?.text).toBe('0/2');
    expect(segment(quiet, 'subs')?.tone).toBe('quiet');
  });
});

describe('headlinePr', () => {
  it('prefers an open PR, then the newest merged one, then the last linked', () => {
    const merged = (n: number, at: string) => pr({ number: n, state: 'merged', mergedAt: at, mergeSha: SHA });
    expect(headlinePr([])).toBeNull();
    expect(headlinePr([merged(1, '2026-07-01T00:00:00.000Z'), pr({ number: 2 })])?.number).toBe(2);
    expect(headlinePr([merged(1, '2026-07-01T00:00:00.000Z'), merged(3, '2026-07-03T00:00:00.000Z')])?.number).toBe(3);
    expect(headlinePr([pr({ number: 4, state: 'closed' }), pr({ number: 5, state: 'closed' })])?.number).toBe(5);
  });
});

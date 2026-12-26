import { describe, expect, it } from 'bun:test';
import {
  autoReviews,
  dealLenses,
  DEFAULT_REBUILD,
  evaluateLimits,
  type Finding,
  judgeBuild,
  loopRoleOf,
  resolveRebuild,
  REVIEW_BUDGET,
  reviewSeats,
  reviewText,
  thinksNow,
  type WeighRequest,
  weighingProblems,
} from '../../../contract/index.ts';

const SHA = 'a'.repeat(40);
const finding = (id: number, over: Partial<Finding> = {}): Finding => ({
  id: `fnd-${String(id)}`,
  issue: `issue-${String(id)}`,
  reviewer: 'nova',
  lens: 'edge-cases',
  severity: 'medium',
  text: `fault ${String(id)}`,
  evidence: [{ kind: 'input', detail: 'limit -3 is accepted' }],
  outsideDiff: false,
  ...over,
});
const need = (id: number) =>
  ({ place: 'need', finding: `fnd-${String(id)}`, why: 'a guest sees it', mustHold: 'refused' }) as const;
const note = (id: number) => ({ place: 'note', finding: `fnd-${String(id)}`, why: 'rare', line: 'one line' }) as const;
const weighing = (places: WeighRequest['places'], over: Partial<WeighRequest> = {}): WeighRequest => ({
  sha: SHA,
  places,
  earlier: [],
  keep: [],
  ...over,
});

describe('settings', () => {
  it('takes the project over the machine over the default, key by key, minutes one by one', () => {
    const got = resolveRebuild(
      { rounds: 4, sentBack: 1, minutes: { builder: 60, other: 5 } },
      { rounds: 9, minutes: { builder: 120 } },
    );
    expect(got).toEqual({
      ...DEFAULT_REBUILD,
      rounds: 9,
      sentBack: 1,
      minutes: { builder: 120, reviewer: DEFAULT_REBUILD.minutes.reviewer, other: 5 },
    });
    expect(resolveRebuild(undefined, undefined)).toEqual(DEFAULT_REBUILD);
  });
});

describe('seats', () => {
  it('gives a small safe change one review, a risky one two makers for each of three areas', () => {
    expect(autoReviews('tiny', 'low')).toEqual({ makers: 1, areas: 1 });
    expect(autoReviews('tiny', 'high')).toEqual({ makers: 2, areas: 3 });
    expect(autoReviews('medium', 'low')).toEqual({ makers: 2, areas: 1 });
    expect(autoReviews('large', 'low')).toEqual({ makers: 2, areas: 3 });
  });

  it('seats every area with every maker, each seat once, and deals every lens', () => {
    const lenses = ['spec-fit', 'rules', 'edge-cases', 'security'] as const;
    const seats = reviewSeats({ size: 'large', risk: 'low', lenses, settings: DEFAULT_REBUILD });
    expect(seats).toHaveLength(6);
    expect(new Set(seats.map(seat => seat.slot)).size).toBe(6);
    for (const maker of [0, 1])
      expect(
        seats
          .filter(seat => seat.maker === maker)
          .flatMap(seat => seat.lenses)
          .sort(),
      ).toEqual([...lenses].sort());
    expect(reviewSeats({ size: 'large', risk: 'high', lenses, settings: { makers: 3, areas: 1 } })).toHaveLength(3);
    expect(dealLenses(['rules'], 5)).toEqual([['rules']]);
  });

  it('reads what a seat does from its name', () => {
    expect(['review:2:1', 'dampener', 'checkpointer', 'redesign', 'builder'].map(loopRoleOf)).toEqual([
      'reviewer',
      'dampener',
      'checkpointer',
      'redesign',
      'builder',
    ]);
    expect(loopRoleOf('worker')).toBeUndefined();
  });
});

describe('the weighing', () => {
  const check = (places: WeighRequest['places'], findings: readonly Finding[], over: Partial<WeighRequest> = {}) =>
    weighingProblems({ weighing: weighing(places, over), findings, unsettled: ['fnd-90'] });
  const settled = { earlier: [{ finding: 'fnd-90', gone: true, how: 'ran its test' }] };

  it('accepts one place for each finding and an answer for each old need', () => {
    const merged = { place: 'merged', finding: 'fnd-2', into: 'fnd-1' } as const;
    expect(check([need(1), merged, note(3)], [finding(1), finding(2), finding(3)], settled)).toEqual([]);
  });

  it('refuses a finding left out, placed twice or unknown, and an old need nobody settles', () => {
    expect(check([need(1), note(1), note(7)], [finding(1), finding(2)])).toHaveLength(4);
    const twice = { earlier: [...settled.earlier, ...settled.earlier, { finding: 'fnd-91', gone: true, how: 'x' }] };
    expect(check([], [], twice)).toHaveLength(2);
  });

  it('never lowers a proved finding about a goal, security or data, not by a merge either', () => {
    const goal = finding(1, { evidence: [{ kind: 'goal', detail: 'G1' }] });
    const data = finding(1, { lens: 'data' });
    for (const proved of [goal, data]) {
      expect(check([note(1)], [proved], settled)).toHaveLength(1);
      expect(
        check([{ place: 'merged', finding: 'fnd-1', into: 'fnd-2' }, note(2)], [proved, finding(2)], settled),
      ).toHaveLength(1);
    }
  });

  it('never lets a tool close what is about a goal, security or data: not marked, not merged, not with the dampener’s own proof', () => {
    const mechanical = (id: number) => ({ ...need(id), mechanical: true }) as const;
    const goal = finding(1, { evidence: [{ kind: 'goal', detail: 'G1' }] });
    for (const matters of [goal, finding(1, { lens: 'data' }), finding(1, { lens: 'security' })]) {
      expect(check([mechanical(1)], [matters], settled)).toHaveLength(1);
      expect(
        check([{ place: 'merged', finding: 'fnd-1', into: 'fnd-2' }, mechanical(2)], [matters, finding(2)], settled),
      ).toHaveLength(1);
      expect(
        check([{ place: 'merged', finding: 'fnd-1', into: 'fnd-2' }, need(2)], [matters, finding(2)], settled),
      ).toEqual([]);
    }
    const read = finding(1, { lens: 'security', evidence: [{ kind: 'code-reading', detail: 'looks open' }] });
    const proof = { kind: 'input', detail: 'a guest opens it' } as const;
    expect(check([{ ...mechanical(1), proof }], [read], settled)).toHaveLength(1);
    expect(check([mechanical(1)], [finding(1)], settled)).toEqual([]);
  });

  it('refuses a need without proof, and a merge into itself or into a merged one', () => {
    const read = finding(1, { evidence: [{ kind: 'code-reading', detail: 'looks wrong' }] });
    expect(check([need(1)], [read], settled)).toHaveLength(1);
    expect(check([note(1)], [read], settled)).toEqual([]);
    const proof = { kind: 'input', detail: 'limit -3 is accepted' } as const;
    expect(check([{ ...need(1), proof }], [read], settled)).toEqual([]);
    const loop = [
      { place: 'merged', finding: 'fnd-1', into: 'fnd-2' },
      { place: 'merged', finding: 'fnd-2', into: 'fnd-2' },
    ] as const;
    expect(check([...loop], [finding(1), finding(2)], settled)).toHaveLength(2);
  });
});

describe('the judge', () => {
  const good = {
    sha: SHA,
    openNeeds: 0,
    checks: [{ name: 'local:test', result: 'pass' as const }],
    goals: [{ id: 'G1', shown: true }],
    waiting: [],
  };
  it('passes only when nothing is open, red, not run, hidden or awaited', () => {
    expect(judgeBuild(good)).toEqual({ pass: true });
    const bad = [
      { ...good, openNeeds: 1 },
      { ...good, checks: [{ name: 'local:test', result: 'fail' as const }] },
      { ...good, checks: [{ name: 'local:test', result: 'missing' as const }] },
      { ...good, goals: [] },
      { ...good, goals: [{ id: 'G1', shown: false }] },
      { ...good, waiting: ['review:1:1'] },
    ];
    for (const facts of bad) {
      const verdict = judgeBuild(facts);
      expect(verdict.pass ? [] : verdict.reasons).toHaveLength(1);
    }
  });

  it('stops at the round limit, at two unfinished rounds and at the deadline, and thinks from the third failed round on', () => {
    const at = { settings: DEFAULT_REBUILD, failed: 0, unfinished: 0, nowMs: 100 };
    expect(evaluateLimits({ ...at, failed: 5, unfinished: 1, deadlineMs: 101 })).toBeNull();
    expect(evaluateLimits({ ...at, failed: 6 })?.reason).toBe('round-cap');
    expect(evaluateLimits({ ...at, unfinished: 2 })?.reason).toBe('missed-rounds');
    expect(evaluateLimits({ ...at, failed: 6, deadlineMs: 100 })?.reasons).toEqual(['deadline-passed', 'round-cap']);
    expect([2, 3, 4].map(failed => thinksNow(DEFAULT_REBUILD, failed))).toEqual([false, true, true]);
  });
});

describe('the one review', () => {
  const needs = (count: number, size = 10) =>
    Array.from({ length: count }, (_, index) => ({
      finding: finding(index + 1, {
        file: 'src/limit.ts',
        line: 3,
        text: `fault ${String(index + 1)} ${'x'.repeat(size)}`,
      }),
      round: 1,
      why: 'a guest sees it',
      mustHold: 'refused',
    }));
  const base = { keep: [], needs: [], settled: [], red: [], design: undefined, showCommand: 'fy round show F1' };

  it('holds the design, the needs in their order, the red checks and what must stay', () => {
    const text = reviewText({
      ...base,
      keep: ['the form keeps its words'],
      settled: ['an empty name is refused'],
      needs: needs(2),
      red: [{ name: 'local:test', tail: '1 fail' }],
      design: { answer: 'new', why: 'two owners of one fact', page: 'One table owns the limit.' },
      goOn: 'one more build can do it',
    });
    const order = [
      'One table owns the limit.',
      'one more build can do it',
      'fault 1',
      'fault 2',
      '1 fail',
      'the form keeps',
      'an empty name',
    ];
    const places = order.map(words => text.indexOf(words));
    expect(places.every(place => place >= 0)).toBe(true);
    expect([...places].sort((a, b) => a - b)).toEqual(places);
  });

  it('never grows past its budget by more than its headings, and counts what it left out', () => {
    const text = reviewText({ ...base, needs: needs(40, 1000) });
    expect(text.length).toBeLessThan(REVIEW_BUDGET + 500);
    expect(text).toContain('more did not fit here: read them with `fy round show F1`');
    expect(text).toContain('fault 1 ');
  });
});

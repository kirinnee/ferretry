import { describe, expect, test } from 'bun:test';
import { DEFAULT_MACHINE_LOOP_CEILING, DEFAULT_PROJECT_LOOP_SETTINGS, effectiveLimits } from '../../contract/index.ts';
import { moneyNearSentence, moneyStopSentence } from '../../contract/money-words.ts';
import { decideMoney, type MoneyInput, type MoneySession } from '../../daemon/lib/rounds/money.ts';

const run = { task: 'F12', generation: 1, project: 'invented-project', startedAt: 100 };
const other = { task: 'F99', generation: 1, project: 'invented-project', startedAt: 100 };
const limits = effectiveLimits({ budget: {}, stop: {} }, DEFAULT_PROJECT_LOOP_SETTINGS, DEFAULT_MACHINE_LOOP_CEILING);
const input = (patch: Partial<MoneyInput> = {}): MoneyInput => ({
  run,
  runs: [run, other],
  sessions: [],
  limits,
  now: 1000,
  day: { startMs: 0, endMs: 10_000 },
  start: true,
  unknownForMs: 0,
  settleTight: true,
  ...patch,
});
const ended = (usd: number, patch: Partial<MoneySession> = {}): MoneySession => ({
  id: 'invented-builder',
  ...run,
  startedAt: 100,
  endedAt: 500,
  live: false,
  closed: true,
  usdMicros: Math.round(usd * 1_000_000),
  ...patch,
});
const working = (usd: number, patch: Partial<MoneySession> = {}): MoneySession =>
  ended(usd, { live: true, closed: false, endedAt: null, ...patch });

describe('just under a limit', () => {
  test('$2.80 of $3.00, nobody working: the ordinary stop, for this run, in true words', () => {
    const result = decideMoney(input({ sessions: [ended(2.8)] }));
    expect(result.kind).toBe('stop');
    if (result.kind !== 'stop') throw new Error('expected a stop');
    expect(result.onlyThisRun).toBe(true);
    expect(result.refusal).toEqual({ kind: 'needs-yes', scope: 'run' });
    expect(result.sentence).toBe('Used $2.80 of $3.00. The $0.20 left is too little to start the next ferret.');
  });

  test('the door’s own answer to a start (not the runner’s check) never makes the stop, and is final', () => {
    const result = decideMoney(input({ settleTight: false, sessions: [ended(2.8)] }));
    expect(result.kind).toBe('refuse');
    if (result.kind === 'allow') throw new Error('expected a refusal');
    expect(result.refusal).toEqual({ kind: 'needs-yes', scope: 'run' });
  });

  test('a member still working: the start waits, as before', () => {
    const result = decideMoney(input({ sessions: [working(2.8)] }));
    expect(result.kind).toBe('refuse');
  });

  test('$2.60 of $3.00 leaves room for one reserve: it starts', () => {
    expect(decideMoney(input({ sessions: [ended(2.6)] })).kind).toBe('allow');
  });

  test('a day limit: the same stop, for this run only, saying "This project … today"', () => {
    const tight = { ...limits, projectUsdPerDay: { ...limits.projectUsdPerDay, value: 10 } };
    const result = decideMoney(input({ limits: tight, sessions: [ended(9.2, { ...other, id: 'invented-other' })] }));
    expect(result.kind).toBe('stop');
    if (result.kind !== 'stop') throw new Error('expected a stop');
    expect(result.onlyThisRun).toBe(true);
    expect(result.refusal).toMatchObject({ kind: 'later', scope: 'project-day', laterAtMs: 10_000 });
    expect(result.sentence).toBe(
      'This project used $9.20 of $10.00 today. The $0.80 left is too little to start the next ferret.',
    );
  });

  test('only the reserves of other runs fill a day limit: the start waits, and the door says it passes', () => {
    const tight = { ...limits, projectUsdPerDay: { ...limits.projectUsdPerDay, value: 10 } };
    const others = ['a', 'b', 'c'].map(id => working(2.5, { ...other, id: `invented-${id}` }));
    for (const settleTight of [true, false]) {
      const result = decideMoney(input({ limits: tight, sessions: others, settleTight }));
      expect(result.kind).toBe('refuse');
      if (result.kind === 'allow') throw new Error('expected a refusal');
      expect(result.refusal).toMatchObject({ kind: 'later', scope: 'project-day', passes: true });
    }
  });

  test('a refusal with no room for even one reserve is final: no passes field', () => {
    const result = decideMoney(input({ settleTight: false, sessions: [ended(2.8)] }));
    if (result.kind === 'allow') throw new Error('expected a refusal');
    expect('passes' in result.refusal).toBe(false);
  });
});

describe('the words of a stop made before the limit', () => {
  test('used below the limit reads as too little left; at or over it, as the reached limit', () => {
    expect(moneyNearSentence('run', 2.8, 3)).toBe(
      'Used $2.80 of $3.00. The $0.20 left is too little to start the next ferret.',
    );
    expect(moneyNearSentence('task-day', 2.8, 3)).toBe(
      'This task used $2.80 of $3.00 today. The $0.20 left is too little to start the next ferret.',
    );
    expect(moneyNearSentence('machine-day', 9, 10)).toContain('All loops on this computer used $9.00 of $10.00 today.');
    expect(moneyStopSentence('run', 2.8, 3)).toBe(moneyNearSentence('run', 2.8, 3));
    expect(moneyStopSentence('run', 3.1, 3)).toBe('Used $3.10. The limit for one run is $3.00.');
  });
});

describe('a living member just under the limit: waited for at most one role time, then the same stop', () => {
  test('refuses and says it waits; with the wait over, the same stop is made', () => {
    const waiting = decideMoney(input({ sessions: [working(2.8)] }));
    expect(waiting.kind).toBe('refuse');
    if (waiting.kind !== 'refuse') throw new Error('expected a refusal');
    expect(waiting.tightWaits).toBe(true);
    const over = decideMoney(input({ sessions: [working(2.8)], liveWaitedOut: true }));
    expect(over.kind).toBe('stop');
  });
});

test('e4: a limit that is final is named before one that only other runs’ reserves fill (which passes)', () => {
  const tight = { ...limits, projectUsdPerDay: { ...limits.projectUsdPerDay, value: 10 } };
  // The project day is full by the reserves of three other live ferrets; this run's own limit has only $0.20 left.
  const others = ['a', 'b', 'c'].map(id => working(1.5, { ...other, id: `invented-${id}` }));
  const result = decideMoney(input({ limits: tight, settleTight: false, sessions: [...others, ended(2.8)] }));
  expect(result.kind).toBe('refuse');
  if (result.kind === 'allow') throw new Error('expected a refusal');
  expect(result.refusal).toMatchObject({ kind: 'needs-yes', scope: 'run' });
  expect('passes' in result.refusal).toBe(false);
});

describe('g1: this run’s own members that hold a reserve fill the limit too', () => {
  test('$2.50 of $3.00 with one idle reviewer open: refused, the wait begins; after the role time the same stop', () => {
    const sessions = [ended(2.4), working(0.1, { id: 'invented-reviewer' })];
    const first = decideMoney(input({ sessions }));
    expect(first.kind).toBe('refuse');
    if (first.kind === 'allow') throw new Error('expected a refusal');
    expect(first.tightWaits).toBe(true);
    const later = decideMoney(input({ sessions, liveWaitedOut: true }));
    expect(later.kind).toBe('stop');
    if (later.kind !== 'stop') throw new Error('expected a stop');
    expect(later.onlyThisRun).toBe(true);
    expect(later.sentence).toBe(
      "Used $2.50 of $3.00. The rest is set aside for this task's ferrets that have already started. When they are done, press Go on here.",
    );
  });

  test('the reserves of ANOTHER run never start the wait and never make a stop: the start passes', () => {
    const tight = { ...limits, projectUsdPerDay: { ...limits.projectUsdPerDay, value: 10 } };
    const others = ['a', 'b', 'c'].map(id => working(2.5, { ...other, id: `invented-${id}` }));
    const result = decideMoney(input({ limits: tight, sessions: others, liveWaitedOut: true }));
    expect(result.kind).toBe('refuse');
    if (result.kind === 'allow') throw new Error('expected a refusal');
    expect(result.tightWaits).toBeUndefined();
    expect(result.refusal).toMatchObject({ passes: true });
  });

  test('$2.50 with a member the owner took out while its spend was read only in part: stop after the role time', () => {
    const sessions = [ended(2.5, { finalPartial: true })];
    const first = decideMoney(input({ sessions }));
    if (first.kind === 'allow') throw new Error('expected a refusal');
    expect(first.kind).toBe('refuse');
    expect(first.tightWaits).toBe(true);
    expect(decideMoney(input({ sessions, liveWaitedOut: true })).kind).toBe('stop');
  });
});

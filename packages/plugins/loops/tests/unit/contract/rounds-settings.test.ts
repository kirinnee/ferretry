/**
 * ROUND SETTINGS (owner, 24 Dec 2026: "loop parameters and features should be configurable, and overriden per project"): the
 * defaults, the replace-not-tighten rule, what is a loosening, and the walk that fails when a key is read by nobody.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  classify,
  DEFAULT_ROUNDS,
  evaluateStepBack,
  FAULT_KINDS,
  LOOP_CEILING_CONFIG,
  LOOP_PROJECTS_CONFIG,
  ProjectLoopSettingsSchema,
  MachineLoopCeilingSchema,
  reviewPlan,
  ROUND_KEYS,
  RoundsWrittenSchema,
  roundsLoosenings,
  roundValueOf,
  resolveRounds,
  type RoundsWritten,
} from '../../../contract/index.ts';
import { ev, finding as baseFinding } from './round/support.ts';

const plugins = join(import.meta.dir, '..', '..', '..', '..');
const finding = (kind: 'test' | 'input' | 'goal' | 'rule' | 'code-reading') =>
  baseFinding({ id: 'f', evidence: [ev(kind, 'x')] });

describe('the defaults, written once', () => {
  test('stop after 6 rounds; 3 / 2 / 2; the design check at round 3; 2 tasks at once; 90 and 45 minutes', () => {
    expect(DEFAULT_ROUNDS).toEqual({
      stopAfterRounds: 6,
      sameFaultsRounds: 3,
      faultReturns: 2,
      missedRounds: 2,
      redesignCheckAt: 3,
      tasksAtOnce: 2,
      builderMinutes: 90,
      reviewerMinutes: 45,
      reviewers: 'auto',
      count: { test: true, input: true, goal: true, rule: true },
      readOnly: 'try',
      repairs: { times: 3, days: 14 },
    });
  });

  test('nothing is set: every key is the default and says so', () => {
    expect(resolveRounds(undefined, undefined)).toEqual(DEFAULT_ROUNDS);
    expect(roundValueOf('stopAfterRounds', undefined, undefined)).toEqual({ value: 6, source: 'default' });
  });

  test('keys are bounded and unknown keys are refused', () => {
    expect(RoundsWrittenSchema.safeParse({ stopAfterRounds: 0 }).success).toBe(false);
    expect(RoundsWrittenSchema.safeParse({ stopAfterRounds: 1_001 }).success).toBe(false);
    expect(RoundsWrittenSchema.safeParse({ stopAfterRound: 5 }).success).toBe(false);
    expect(RoundsWrittenSchema.safeParse({ readOnly: 'maybe' }).success).toBe(false);
    expect(RoundsWrittenSchema.safeParse({ reviewers: 3 }).success).toBe(false);
    expect(MachineLoopCeilingSchema.parse({ rounds: { stopAfterRounds: 4 } }).rounds?.stopAfterRounds).toBe(4);
    expect(ProjectLoopSettingsSchema.parse({ rounds: { readOnly: 'note' } }).rounds?.readOnly).toBe('note');
  });
});

describe("a project's value REPLACES the computer's, up or down", () => {
  const machine: RoundsWritten = { stopAfterRounds: 4, readOnly: 'note' };

  test('a project may go above the computer (a loosening is judged elsewhere) and below it', () => {
    expect(roundValueOf('stopAfterRounds', machine, { stopAfterRounds: 9 })).toEqual({ value: 9, source: 'project' });
    expect(roundValueOf('stopAfterRounds', machine, { stopAfterRounds: 2 })).toEqual({ value: 2, source: 'project' });
  });

  test("a key the project does not name is the computer's; one neither names is the default", () => {
    const resolved = resolveRounds(machine, { sameFaultsRounds: 5 });
    expect(resolved.stopAfterRounds).toBe(4);
    expect(roundValueOf('stopAfterRounds', machine, {}).source).toBe('machine');
    expect(resolved.sameFaultsRounds).toBe(5);
    expect(resolved.readOnly).toBe('note');
    expect(resolved.faultReturns).toBe(2);
    expect(roundValueOf('faultReturns', machine, {}).source).toBe('default');
  });

  test('a nested key replaces on its own: switching one kind of problem off leaves the others on', () => {
    expect(resolveRounds(undefined, { count: { goal: false } }).count).toEqual({
      test: true,
      input: true,
      goal: false,
      rule: true,
    });
  });
});

describe('what is a loosening (held for the owner)', () => {
  const was = (project?: RoundsWritten, machine?: RoundsWritten) => ({ project, machine });

  test('a higher stop, a later design check, more time, more at once are loosenings; lower ones are not', () => {
    for (const key of [
      'stopAfterRounds',
      'sameFaultsRounds',
      'faultReturns',
      'missedRounds',
      'redesignCheckAt',
    ] as const) {
      expect(roundsLoosenings(was({ [key]: 4 }), was({ [key]: 8 }))).toHaveLength(1);
      expect(roundsLoosenings(was({ [key]: 8 }), was({ [key]: 4 }))).toEqual([]);
    }
    expect(roundsLoosenings(was({ builderMinutes: 60 }), was({ builderMinutes: 120 }))).toHaveLength(1);
    expect(roundsLoosenings(was({ tasksAtOnce: 1 }), was({ tasksAtOnce: 3 }))).toHaveLength(1);
  });

  test('switching a kind of problem off is a loosening, switching it on is not', () => {
    expect(roundsLoosenings(was({ count: { rule: true } }), was({ count: { rule: false } }))).toHaveLength(1);
    expect(roundsLoosenings(was({ count: { rule: false } }), was({ count: { rule: true } }))).toEqual([]);
  });

  test('what a reviewer only read: count -> try -> note is looser, and fewer reviewers are looser', () => {
    expect(roundsLoosenings(was({ readOnly: 'try' }), was({ readOnly: 'note' }))).toHaveLength(1);
    expect(roundsLoosenings(was({ readOnly: 'note' }), was({ readOnly: 'try' }))).toEqual([]);
    expect(roundsLoosenings(was({ readOnly: 'count' }), was({ readOnly: 'try' }))).toHaveLength(1);
    expect(roundsLoosenings(was({ reviewers: 2 }), was({ reviewers: 1 }))).toHaveLength(1);
    expect(roundsLoosenings(was({ reviewers: 1 }), was({ reviewers: 2 }))).toEqual([]);
  });

  test('naming a value where none stood is judged against the default; taking one out falls back to it', () => {
    expect(roundsLoosenings(was({}), was({ stopAfterRounds: 5 }))).toEqual([]);
    expect(roundsLoosenings(was({}), was({ stopAfterRounds: 9 }))).toHaveLength(1);
    expect(roundsLoosenings(was({ stopAfterRounds: 9 }), was({}))).toEqual([]);
    expect(roundsLoosenings(was({ stopAfterRounds: 4 }), was({}))).toHaveLength(1);
  });

  test('the config defs judge the rounds block, and no other key is made looser by it', () => {
    const project = (rounds?: RoundsWritten) => ProjectLoopSettingsSchema.parse(rounds === undefined ? {} : { rounds });
    expect(LOOP_PROJECTS_CONFIG.loosens(project(), project({ stopAfterRounds: 9 }))).toHaveLength(1);
    expect(LOOP_PROJECTS_CONFIG.loosens(project(), project({ stopAfterRounds: 3 }))).toEqual([]);
    expect(LOOP_PROJECTS_CONFIG.loosens(project({ stopAfterRounds: 9 }), project({ stopAfterRounds: 9 }))).toEqual([]);
    const machine = (rounds?: RoundsWritten) => MachineLoopCeilingSchema.parse(rounds === undefined ? {} : { rounds });
    expect(LOOP_CEILING_CONFIG.loosens(machine(), machine({ count: { test: false } }))).toHaveLength(1);
    expect(LOOP_CEILING_CONFIG.loosens(machine({ count: { test: false } }), machine())).toEqual([]);
  });
});

describe('the rules read the settings', () => {
  test('a kind of problem switched off no longer makes a need', () => {
    const counted = { ...DEFAULT_ROUNDS.count, goal: false };
    expect(classify(finding('goal'), { ...DEFAULT_ROUNDS, count: counted })).toBe('note');
    expect(classify(finding('goal'), DEFAULT_ROUNDS)).toBe('need');
    for (const kind of FAULT_KINDS) expect(classify(finding(kind), DEFAULT_ROUNDS)).toBe('need');
  });

  test('what a reviewer only read in the code: try first, a note, or a need', () => {
    expect(classify(finding('code-reading'), DEFAULT_ROUNDS)).toBe('verify');
    expect(classify(finding('code-reading'), { ...DEFAULT_ROUNDS, readOnly: 'note' })).toBe('note');
    expect(classify(finding('code-reading'), { ...DEFAULT_ROUNDS, readOnly: 'count' })).toBe('need');
  });

  test('reviewers: auto is the rule of size and risk, 1 and 2 are what a person set', () => {
    expect(reviewPlan('tiny', 'low', [], undefined, 'auto').reviewers).toBe(1);
    expect(reviewPlan('large', 'high', [], undefined, 'auto').reviewers).toBe(2);
    expect(reviewPlan('large', 'high', [], undefined, 1).reviewers).toBe(1);
    expect(reviewPlan('tiny', 'low', [], undefined, 2)).toMatchObject({ reviewers: 2, differentMakers: true });
  });

  test('the design check comes at the round a person set', () => {
    const marks = (issue: string, file: string) => ({ issues: [issue], files: [file] });
    const input = { before: marks('a', 'x.ts'), current: marks('b', 'y.ts'), fired: false };
    expect(evaluateStepBack({ ...input, at: 3, changes: 1 })).toBeNull();
    expect(evaluateStepBack({ ...input, at: 2, changes: 1 })).not.toBeNull();
    expect(evaluateStepBack({ ...input, at: 5, changes: 3 })).toBeNull();
  });
});

describe('the walk: every key is read by somebody, or says why not', () => {
  const leaves = (value: unknown, prefix = ''): string[] =>
    typeof value === 'object' && value !== null
      ? Object.entries(value).flatMap(([key, inner]) => leaves(inner, prefix === '' ? key : `${prefix}.${key}`))
      : [prefix];

  test('the key list and the defaults name the same keys, so a new key must be registered here', () => {
    expect(ROUND_KEYS.map(key => key.path).sort()).toEqual(leaves(DEFAULT_ROUNDS).sort());
  });

  test('every key names the file that reads it, and that file really holds the key', () => {
    for (const key of ROUND_KEYS) {
      if (typeof key.reader !== 'string') {
        expect(key.reader.unreadWhy.length).toBeGreaterThan(10);
        continue;
      }
      const text = readFileSync(join(plugins, key.reader), 'utf8');
      const name = key.path.split('.')[0] as string;
      expect(text, `${key.path} is not read by ${key.reader}`).toMatch(new RegExp(`\\b${name}\\b`, 'u'));
    }
  });

  test('only the keys of work that has not landed are unread', () => {
    const unread = ROUND_KEYS.filter(key => typeof key.reader !== 'string').map(key => key.path);
    expect(unread.sort()).toEqual(['repairs.days', 'repairs.times', 'tasksAtOnce']);
  });
});

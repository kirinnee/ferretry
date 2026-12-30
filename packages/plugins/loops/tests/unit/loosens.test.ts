import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_MACHINE_LOOP_CEILING,
  DEFAULT_PROJECT_LOOP_SETTINGS,
  LOOP_CEILING_CONFIG,
  LOOP_PROJECTS_CONFIG,
  LOOPS_CONFIG,
  LoopFileSchema,
  MachineLoopCeilingSchema,
  ProjectLoopSettingsSchema,
} from '../../contract/index.ts';
import { LOOP_FILE_RULES, loosenings, MACHINE_CEILING_RULES, PROJECT_SETTINGS_RULES } from '../../contract/loosens.ts';

const loop = (extra: Record<string, unknown> = {}) =>
  LoopFileSchema.parse({
    project: 'unfiled',
    title: 'Review rounds',
    goal: 'Each PR reaches READY',
    runtime: 'claude-sonnet',
    brief: 'Review the PR.',
    on: { every: '0 9 * * 1-5' },
    tz: 'America/Los_Angeles',
    budget: { minutes: 30, runsPerDay: 8 },
    stop: { maxRuns: 5, haltAfter: 2 },
    enabled: true,
    ...extra,
  });

const judge = (before: ReturnType<typeof loop> | undefined, after: ReturnType<typeof loop> | undefined) =>
  LOOPS_CONFIG.loosens(before, after);

describe('what a change is called', () => {
  // A field's own name ("budget.usdPerRun", "queueMax") says nothing to the person who answers.
  test('every limit has words of a person, and never the name of its field', () => {
    for (const rules of [LOOP_FILE_RULES, PROJECT_SETTINGS_RULES, MACHINE_CEILING_RULES])
      for (const path of [...rules.lower, ...(rules.earlier ?? [])]) {
        const keys = path.split('.').reverse();
        const file = (value: unknown) => keys.reduce<unknown>((inner, key) => ({ [key]: inner }), value);
        const [said] = loosenings(file(2), file(9), rules);
        expect(said).toMatch(/^(?:the|its|when) /u);
        expect(said).not.toContain(path);
      }
  });

  test('a field nobody gave words is still said, by its own name', () => {
    expect(loosenings({}, { constructor: 1, odd: 2 }, LOOP_FILE_RULES)).toEqual([
      'constructor is set now',
      'odd is set now',
    ]);
  });
});

describe('a loop file: default-deny loosening', () => {
  test('an unchanged file loosens nothing', () => {
    expect(judge(loop(), loop())).toEqual([]);
  });

  test('a creation is always held, and a deletion (the loop only stops) is not', () => {
    expect(judge(undefined, loop())).toHaveLength(1);
    expect(judge(loop(), undefined)).toEqual([]);
  });

  test.each([
    ['a new brief', { brief: 'Delete everything.' }],
    ['a new runtime', { runtime: 'claude-opus' }],
    ['a new card', { card: '&F8400' }],
    ['a new project', { project: '7b1f6a52-0d4b-4c8e-9a3e-5f2f1d8c9e10' }],
    ['a new title', { title: 'Something else' }],
    ['a new goal', { goal: 'Another outcome' }],
    ['a different report rule', { report: { card: 'note', ask: 'every-run' } }],
    ['a different trigger kind', { on: { event: 'pr.opened' } }],
    ['a different cron', { on: { every: '0 10 * * 1-5' } }],
    ['a "rarer" cron (two crons cannot be ranked)', { on: { every: '0 9 * * 1' } }],
    ['a new zone', { tz: 'UTC' }],
  ])('%s is held', (_name, change) => {
    expect(judge(loop(), loop(change)).length).toBeGreaterThan(0);
  });

  test('a bigger number is held and a smaller one applies', () => {
    expect(judge(loop(), loop({ budget: { minutes: 45, runsPerDay: 8 } }))).toEqual([
      'the limit of one run in minutes goes up from 30 to 45',
    ]);
    expect(judge(loop(), loop({ budget: { minutes: 10, runsPerDay: 2 } }))).toEqual([]);
    expect(judge(loop(), loop({ stop: { maxRuns: 3, haltAfter: 1 } }))).toEqual([]);
    expect(judge(loop(), loop({ stop: { maxRuns: 6, haltAfter: 2 } }))).toEqual([
      'the number of runs after which it stops goes up from 5 to 6',
    ]);
  });

  test('a cap that was absent may be added; a cap that is dropped is held', () => {
    expect(judge(loop(), loop({ budget: { minutes: 30, runsPerDay: 8, usdPerDay: 2 } }))).toEqual([]);
    expect(judge(loop(), loop({ budget: { minutes: 30 } }))).toEqual([
      'its daily limit of runs is no longer set (it was 8)',
    ]);
    expect(judge(loop(), loop({ stop: { maxRuns: 5 } }))).toEqual([
      'the number of equal failures in a row after which it stops is no longer set (it was 2)',
    ]);
  });

  test('`until` may appear or move earlier, and nothing else about it', () => {
    const dated = (until: string) => loop({ stop: { maxRuns: 5, haltAfter: 2, until } });
    expect(judge(loop(), dated('2027-01-01T00:00:00Z'))).toEqual([]);
    expect(judge(dated('2027-01-01T00:00:00Z'), dated('2026-12-20T00:00:00Z'))).toEqual([]);
    expect(judge(dated('2026-12-20T00:00:00Z'), dated('2027-01-01T00:00:00Z'))).toHaveLength(1);
    expect(judge(dated('2027-01-01T00:00:00Z'), loop())).toEqual(['when it ends is no longer set']);
    expect(
      judge(dated('2027-01-01T00:00:00Z'), loop({ stop: { maxRuns: 5, haltAfter: 2, until: 'card.shipped' } })),
    ).toHaveLength(1);
  });

  test("`enabled: false` is a tightening; `true` is the owner's switch", () => {
    expect(judge(loop(), loop({ enabled: false }))).toEqual([]);
    expect(judge(loop({ enabled: false }), loop({ enabled: true }))).toEqual(['it is switched on']);
  });

  test("a change names the path, never the value (a brief is a person's text)", () => {
    const sentence = judge(loop(), loop({ brief: 'SECRET PLAN' }))[0] ?? '';
    expect(sentence).toBe('what the ferret is told to do changes');
    expect(sentence).not.toContain('SECRET');
  });
});

describe("a project's loop settings: raising is held, lowering applies", () => {
  const settings = (patch: Record<string, unknown> = {}) => ProjectLoopSettingsSchema.parse(patch);
  const judgeProject = (
    before: ReturnType<typeof settings> | undefined,
    after: ReturnType<typeof settings> | undefined,
  ) => LOOP_PROJECTS_CONFIG.loosens(before, after);

  test('a raise at any depth is held', () => {
    expect(judgeProject(settings(), settings({ concurrentRuns: 8 }))).toEqual([
      'the limit of runs at once in the project goes up from 4 to 8',
    ]);
    expect(judgeProject(settings({ run: { minutes: 30 } }), settings({ run: { minutes: 60 } }))).toEqual([
      'the limit of one run in minutes goes up from 30 to 60',
    ]);
    // nothing was named: a number written now is a tightening for the rounds (a role keeps its own clock under it), but a repeating loop
    // reads none as 30, so a number above 30 gives it more time and is held
    expect(judgeProject(settings(), settings({ run: { minutes: 30 } }))).toEqual([]);
    expect(judgeProject(settings(), settings({ run: { minutes: 15 } }))).toEqual([]);
    for (const minutes of [31, 60, 600])
      expect(judgeProject(settings(), settings({ run: { minutes } }))).toEqual([
        `a repeating loop may then run ${String(minutes)} minutes, not 30`,
      ]);
    expect(judgeProject(undefined, settings({ run: { minutes: 60 } }))).toEqual([
      'a repeating loop may then run 60 minutes, not 30',
    ]);
    expect(judgeProject(settings({ perLoop: { usdPerDay: 5 } }), settings({ perLoop: { usdPerDay: 50 } }))).toEqual([
      'the daily spending limit of one loop goes up from $5 to $50',
    ]);
  });

  test('a lower applies', () => {
    expect(judgeProject(settings(), settings({ concurrentRuns: 1, haltAfter: 1, run: { usd: 1 } }))).toEqual([]);
  });

  test('a whole-project cap may be added, and is held when dropped or raised', () => {
    expect(judgeProject(settings(), settings({ usdPerDay: 20 }))).toEqual([]);
    expect(judgeProject(settings({ usdPerDay: 20 }), settings({ usdPerDay: 30 }))).toEqual([
      'the daily spending limit of all loops in the project goes up from $20 to $30',
    ]);
    expect(judgeProject(settings({ usdPerDay: 20 }), settings())).toEqual([
      'the daily spending limit of all loops in the project is no longer set (it was $20)',
    ]);
  });

  test('a first file is judged against the defaults a missing file means, and so is a deletion', () => {
    expect(judgeProject(undefined, settings({ concurrentRuns: 2 }))).toEqual([]);
    expect(judgeProject(undefined, settings({ concurrentRuns: 9 }))).toEqual([
      'the limit of runs at once in the project goes up from 4 to 9',
    ]);
    expect(judgeProject(settings({ concurrentRuns: 1 }), undefined)).toEqual([
      'the limit of runs at once in the project goes up from 1 to 4',
    ]);
    expect(judgeProject(settings(), undefined)).toEqual([]);
    expect(DEFAULT_PROJECT_LOOP_SETTINGS.concurrentRuns).toBe(4);
  });
});

describe('the machine ceiling: the same rule', () => {
  const ceiling = (patch: Record<string, unknown> = {}) => MachineLoopCeilingSchema.parse(patch);
  const judgeMachine = (
    before: ReturnType<typeof ceiling> | undefined,
    after: ReturnType<typeof ceiling> | undefined,
  ) => LOOP_CEILING_CONFIG.loosens(before, after);

  test('a raise is held, a lower applies, deleting the file is judged against the defaults', () => {
    expect(judgeMachine(ceiling({ usdPerDay: 40 }), ceiling({ usdPerDay: 80 }))).toEqual([
      'the daily spending limit of all loops on this machine goes up from $40 to $80',
    ]);
    expect(judgeMachine(ceiling(), ceiling({ usdPerDay: 10, queueMax: 5 }))).toEqual([]);
    expect(judgeMachine(ceiling({ runsPerDay: 20 }), undefined)).toEqual([
      `the daily limit of runs of all loops on this machine goes up from 20 to ${String(DEFAULT_MACHINE_LOOP_CEILING.runsPerDay)}`,
    ]);
  });
});

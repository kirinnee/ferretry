import { describe, expect, it } from 'bun:test';
import {
  DEFAULT_MACHINE_LOOP_CEILING,
  DEFAULT_PROJECT_LOOP_SETTINGS,
  LOOP_CEILING_CONFIG,
  LOOP_PROJECTS_CONFIG,
  MachineSettingsFileSchema,
  ProjectSettingsFileSchema,
  readRebuild,
} from '../../../contract/index.ts';

const machine = (build?: Record<string, unknown>) => MachineSettingsFileSchema.parse(build ? { build } : {});
const project = (build?: Record<string, unknown>) => ProjectSettingsFileSchema.parse(build ? { build } : {});

describe('the build block beside the old keys', () => {
  it('a file without it reads as before, in both files', () => {
    expect(machine()).toEqual(DEFAULT_MACHINE_LOOP_CEILING);
    expect(project()).toEqual(DEFAULT_PROJECT_LOOP_SETTINGS);
    expect('build' in DEFAULT_MACHINE_LOOP_CEILING).toBe(false);
  });

  it('a typo or a number out of range inside it is refused', () => {
    expect(MachineSettingsFileSchema.safeParse({ build: { rounds: 0 } }).success).toBe(false);
    expect(ProjectSettingsFileSchema.safeParse({ build: { roundz: 3 } }).success).toBe(false);
    expect(ProjectSettingsFileSchema.safeParse({ build: { usdPerDay: 3 } }).success).toBe(false);
  });
});

describe('readRebuild: the project replaces the machine, key by key', () => {
  it('names the defaults when no file says anything', () => {
    expect(readRebuild(undefined, undefined).rounds).toBe(6);
  });

  it('takes the project over the machine and the machine over the default', () => {
    const got = readRebuild(machine({ rounds: 4, sentBack: 1 }), project({ rounds: 9, minutes: { builder: 20 } }));
    expect(got.rounds).toBe(9);
    expect(got.sentBack).toBe(1);
    expect(got.minutes).toEqual({ builder: 20, reviewer: 45, other: 15 });
  });
});

describe('what the block loosens is held, what only tightens applies', () => {
  const held = (before: ReturnType<typeof project> | undefined, after: ReturnType<typeof project> | undefined) =>
    LOOP_PROJECTS_CONFIG.loosens(before, after);
  const heldMachine = (before: ReturnType<typeof machine> | undefined, after: ReturnType<typeof machine> | undefined) =>
    LOOP_CEILING_CONFIG.loosens(before, after);

  it('fewer rounds, fewer minutes, fewer sends back, an earlier thinking round: applies at once', () => {
    const before = project({ rounds: 6, sentBack: 2, thinkAfter: 3, minutes: { builder: 90 } });
    const after = project({ rounds: 4, sentBack: 1, thinkAfter: 2, minutes: { builder: 60 } });
    expect(held(before, after)).toEqual([]);
  });

  it('more of any of them is held, with the two numbers', () => {
    expect(held(project({ rounds: 6 }), project({ rounds: 8 }))).toEqual(['build.rounds goes up from 6 to 8']);
    expect(held(project({ minutes: { reviewer: 45 } }), project({ minutes: { reviewer: 90 } }))).toEqual([
      'build.minutes.reviewer goes up from 45 to 90',
    ]);
  });

  it('the machine file is judged against the defaults a missing block means', () => {
    expect(heldMachine(undefined, machine({ rounds: 3 }))).toEqual([]);
    expect(heldMachine(undefined, machine({ rounds: 12 }))).toEqual(['build.rounds goes up from 6 to 12']);
    expect(heldMachine(machine({ rounds: 9 }), undefined)).toEqual([]);
  });

  // A project's block replaces the machine's values and its file cannot see the machine's, so a default is no yardstick: every key
  // that is new or changed waits, except a number that goes down from the number this same file had.
  it('a first project file waits for every key it names, a lower number too', () => {
    expect(held(undefined, project({ rounds: 3 }))).toEqual(['build.rounds was added']);
    expect(held(undefined, project({ rounds: 12, minutes: { builder: 5 } }))).toEqual([
      'build.minutes.builder was added',
      'build.rounds was added',
    ]);
  });

  it('a number this file adds waits, one it lowers applies, one it drops waits', () => {
    expect(held(project({ rounds: 6 }), project({ rounds: 6, sentBack: 1 }))).toEqual(['build.sentBack was added']);
    expect(held(project({ rounds: 6, sentBack: 2 }), project({ rounds: 4, sentBack: 1 }))).toEqual([]);
    expect(held(project({ rounds: 6 }), project({ sentBack: 1 }))).toEqual([
      'build.rounds was dropped',
      'build.sentBack was added',
    ]);
  });

  it.each([
    ['how many makers', { makers: 3 }],
    ['how many areas', { areas: 2 }],
    ['a command that tidies', { quickFix: ['fmt'] }],
  ])('%s is held', (_name, change) => {
    expect(held(project(), project(change)).length).toBeGreaterThan(0);
  });

  it('the two keys that mean nothing any more are read, and writing, changing or dropping them holds nothing', () => {
    const old = { engine: 'rebuild', loop: 'never', rounds: 5 };
    expect(held(project(), project({ engine: 'today', loop: 'always' }))).toEqual([]);
    expect(held(project(old), project({ rounds: 5 }))).toEqual([]);
    expect(heldMachine(machine(), machine({ engine: 'rebuild', loop: 'never' }))).toEqual([]);
  });

  it('a command list is judged as one value, and a command is never quoted', () => {
    const sentence = held(project({ quickFix: ['one'] }), project({ quickFix: ['one', 'rm -rf x'] }))[0] ?? '';
    expect(sentence).toBe('build.quickFix changed');
  });

  it('the machine file follows the same rule', () => {
    expect(heldMachine(machine({ rounds: 6 }), machine({ rounds: 5 }))).toEqual([]);
    expect(heldMachine(machine({ rounds: 6 }), machine({ rounds: 7 }))).toEqual(['build.rounds goes up from 6 to 7']);
  });
});

describe('a file that stands before anything was in effect', () => {
  // The kernel judges a first file as `loosens(undefined, file)`: the answer here is what it will hold.
  it('is held when it raises a number, and names the key', () => {
    expect(LOOP_PROJECTS_CONFIG.loosens(undefined, project({ rounds: 9 }))).toEqual(['build.rounds was added']);
  });
});

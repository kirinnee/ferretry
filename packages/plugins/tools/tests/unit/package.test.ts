import { describe, expect, test } from 'bun:test';
import {
  defaultSecretName,
  everyMs,
  expiryWords,
  installLabel,
  runsCode,
  SecretReferenceSchema,
  secretReferenceTo,
  skillRefusal,
  ToolAddRequestSchema,
  ToolPackageSchema,
} from '../../contract/index.ts';
import { LOCK, manifest, skill } from './support.ts';

describe('the package manifest', () => {
  test('a complete manifest checks, and "never" is an expiry rule too', () => {
    expect(ToolPackageSchema.safeParse(manifest()).success).toBe(true);
    expect(
      ToolPackageSchema.safeParse(manifest({ expiry: 'never', setup: { kind: 'none' }, secrets: [] })).success,
    ).toBe(true);
  });

  test.each([
    ['an unlocked flake', { flake: { ref: 'github:a/b', lock: 'main' } }],
    ['a flake reference starting with a dash', { flake: { ref: '--impure', lock: LOCK } }],
    ['a flake reference with a space', { flake: { ref: 'github:a/b c', lock: LOCK } }],
    ['an expiry that is not a length', { expiry: { every: 'soon' } }],
    ['a skill folder that climbs', { skill: '../skill' }],
    ['a secret that makes a program run code', { secrets: [{ name: 'LD_PRELOAD', describe: 'x', required: true }] }],
    ['a secret that is not a variable name', { secrets: [{ name: 'lower', describe: 'x', required: true }] }],
    [
      'a secret listed twice',
      {
        secrets: [
          { name: 'A_B', describe: 'x', required: true },
          { name: 'A_B', describe: 'y', required: false },
        ],
      },
    ],
    ['a time-left command with nothing in it', { timeLeft: { command: [] } }],
  ])('refuses %s', (_why, over) => {
    expect(ToolPackageSchema.safeParse(manifest(over as never)).success).toBe(false);
  });

  test('an unknown key is refused, not ignored', () => {
    expect(ToolPackageSchema.safeParse({ ...manifest(), token: 'x' }).success).toBe(false);
  });
});

describe('expiry', () => {
  test('lengths read as milliseconds and as words', () => {
    expect(everyMs('90m')).toBe(5_400_000);
    expect(everyMs('12h')).toBe(43_200_000);
    expect(everyMs('30d')).toBe(2_592_000_000);
    expect(everyMs('0h')).toBeUndefined();
    expect(everyMs('12 h')).toBeUndefined();
    expect(expiryWords('never')).toBe('never expires');
    expect(expiryWords({ every: '12h' })).toBe('every 12 h');
    expect(expiryWords({ every: '30d' })).toBe('every 30 d');
  });
});

describe('names and pointers', () => {
  test('code-running variable names are told from credential names', () => {
    for (const name of ['PATH', 'NODE_OPTIONS', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'FY_TOKEN', 'BASH_ENV'])
      expect(runsCode(name)).toBe(true);
    expect(runsCode('AWS_PROFILE')).toBe(false);
  });

  test('a pointer is a reference and never a value', () => {
    expect(secretReferenceTo('AWS_PROFILE_WORK')).toBe('${secret:AWS_PROFILE_WORK}');
    expect(SecretReferenceSchema.safeParse('${secret:AWS_PROFILE_WORK}').success).toBe(true);
    expect(SecretReferenceSchema.safeParse('a-real-looking-value').success).toBe(false);
    expect(installLabel('aws', 'work')).toBe('aws · work');
  });

  test('an install’s own secret name is TOOL_INSTALL_SLOT, or none when that is too long', () => {
    expect(defaultSecretName('aws', 'work-admin', 'AWS_PROFILE')).toBe('AWS_WORK_ADMIN_AWS_PROFILE');
    expect(defaultSecretName('aws', 'work', 'X'.repeat(70))).toBeUndefined();
  });
});

describe('the skill folder', () => {
  test('a whole skill has no refusal', () => {
    expect(skillRefusal(skill())).toBeUndefined();
  });

  test.each([
    ['no files', []],
    ['no SKILL.md', [{ path: 'a.md', content: 'x' }]],
    [
      'a path given twice in other case',
      [
        { path: 'SKILL.md', content: 'x' },
        { path: 'skill.md', content: 'y' },
      ],
    ],
    [
      'a file inside a file',
      [
        { path: 'SKILL.md', content: 'x' },
        { path: 'a', content: 'y' },
        { path: 'a/b', content: 'z' },
      ],
    ],
    ['one file too large', [{ path: 'SKILL.md', content: 'x'.repeat(128 * 1024 + 1) }]],
    [
      'a skill too large in all',
      Array.from({ length: 9 }, (_, index) => ({
        path: index === 0 ? 'SKILL.md' : `f${String(index)}.md`,
        content: 'x'.repeat(120 * 1024),
      })),
    ],
    [
      'too many files',
      Array.from({ length: 101 }, (_, index) => ({
        path: index === 0 ? 'SKILL.md' : `f${String(index)}`,
        content: 'x',
      })),
    ],
  ])('refuses %s', (_why, files) => {
    expect(skillRefusal(files)).toEqual(expect.any(String));
  });
});

describe('the add request', () => {
  const base = { project: 'p', as: 'work' };
  test('names exactly one of a package and a tool', () => {
    expect(ToolAddRequestSchema.safeParse({ ...base, tool: 'aws' }).success).toBe(true);
    expect(ToolAddRequestSchema.safeParse({ ...base, package: { manifest: manifest(), skill: skill() } }).success).toBe(
      true,
    );
    expect(ToolAddRequestSchema.safeParse(base).success).toBe(false);
    expect(
      ToolAddRequestSchema.safeParse({ ...base, tool: 'aws', package: { manifest: manifest(), skill: skill() } })
        .success,
    ).toBe(false);
  });
  test('a secret mapping carries a name, never a value', () => {
    expect(
      ToolAddRequestSchema.safeParse({ ...base, tool: 'aws', secrets: { AWS_PROFILE: 'MY_PROFILE' } }).success,
    ).toBe(true);
    expect(
      ToolAddRequestSchema.safeParse({ ...base, tool: 'aws', secrets: { AWS_PROFILE: 'not a name, a value!' } })
        .success,
    ).toBe(false);
  });
});

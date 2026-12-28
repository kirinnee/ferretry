import { describe, expect, test } from 'bun:test';
import { STEP_UP_ACTS, stepUpRidesMinute } from '../../../contract/index.ts';

/**
 * THE WALK OVER EVERY ROUTE THAT TAKES A PROOF (owner order 2026-12-28, point 170): each claim in the source names the act it
 * claims, and that act either rides the minute or stands on the always-ask list; there is no unnamed claim (an unnamed claim is
 * seen by no list), unless it says outright that it is the person's own press (`minute: true`).
 */
const root = new URL('../../../../../../', import.meta.url).pathname;
const files = (): string[] => {
  const listed = Bun.spawnSync(['git', 'ls-files', '-z', '--', 'packages/**/*.ts', 'packages/**/*.tsx'], { cwd: root });
  return new TextDecoder()
    .decode(listed.stdout)
    .split('\0')
    .filter(
      file =>
        file !== '' &&
        !file.includes('/tests/') &&
        !file.includes('/testing/') &&
        !file.endsWith('.test.ts') &&
        !file.endsWith('.test.tsx'),
    );
};

interface Claim {
  readonly file: string;
  readonly line: number;
  readonly args: string;
}
const CLAIM = /\b(claimFreshStepUp\??\.?|claimOwnerOnly\w*)\(([^)]*(?:\([^)]*\)[^)]*)*)\)/g;

const claims = (): Claim[] => {
  const found: Claim[] = [];
  for (const file of files()) {
    const text = require('node:fs').readFileSync(root + file, 'utf8') as string;
    if (!text.includes('claimFreshStepUp') && !text.includes('claimOwnerOnly')) continue;
    for (const match of text.matchAll(CLAIM)) {
      const before = text.slice(0, match.index);
      const line = before.split('\n').length;
      const lineText = text.split('\n')[line - 1] ?? '';
      if (
        /^\s*(\*|\/\/)/u.test(lineText) ||
        /^\s*(export )?(async )?function|^\s*(readonly )?claimFreshStepUp/u.test(lineText)
      )
        continue;
      found.push({ file, line, args: (match[2] ?? '').replace(/\s+/gu, ' ').trim() });
    }
  }
  return found;
};

const ACT_KEYS = new Set(Object.keys(STEP_UP_ACTS));
const asks = new Set<string>(Object.values(STEP_UP_ACTS).filter(act => !stepUpRidesMinute(act)));

describe('every claim in the source names an act that rides the minute or stands on the list', () => {
  const all = claims();
  test('the walk found the claims (zero of zero is never green)', () => {
    expect(all.length).toBeGreaterThan(20);
  });

  test('no claim is without a name, unless it says it is the person’s own press', () => {
    const unnamed = all
      .filter(claim => claim.args === '' || claim.args.startsWith('undefined'))
      .filter(claim => !claim.args.includes('minute: true'));
    expect(unnamed.map(claim => `${claim.file}:${claim.line} (${claim.args})`)).toEqual([]);
  });

  test('every act a claim names by key is a real act, and each is one of the two kinds', () => {
    const seen = new Set<string>();
    for (const claim of all) {
      for (const key of claim.args.matchAll(/STEP_UP_ACTS\.(\w+)/gu)) {
        expect(ACT_KEYS.has(key[1] ?? '')).toBe(true);
        const act = STEP_UP_ACTS[key[1] as keyof typeof STEP_UP_ACTS];
        expect(stepUpRidesMinute(act) || asks.has(act)).toBe(true);
        seen.add(act);
      }
    }
    // the always-ask acts that a claim names directly must be exactly ones the order lists
    for (const act of seen)
      if (asks.has(act))
        expect<string[]>([
          'add-device',
          'register-worker',
          'widen-device',
          'loosen-security',
          'reveal-value',
          'export-accounts',
          'copy-accounts',
          'clone-secrets',
          'approve-sign-in-rule',
        ]).toContain(String(act));
  });

  /** The claims that name their act through a name, each with the act it carries (the source says it in the same file). */
  const NAMED_BY_A_NAME = new Map<string, string>([
    ['packages/plugins/plugin-host/daemon/lib/routes.ts|APPROVE_PLUGIN', 'approve-plugin'],
    ['packages/core/gate/contract/owner-values.ts|act', 'reveal-value or export-accounts'],
  ]);
  test('a claim that names no key is one of the two that carry the act in a name, and no other', () => {
    const byName = all
      .filter(
        claim =>
          !/STEP_UP_ACTS\./u.test(claim.args) &&
          claim.args !== '' &&
          !claim.args.includes('minute: true') &&
          // `claimOwnerOnly(call, 'the sentence')`: the act-less owner press, which rides the minute in `claimOwnerOnly` itself
          !/^\w+, '[^']*'$/u.test(claim.args),
      )
      .map(claim => `${claim.file}|${claim.args.split(/[,\s]/u)[0]}`);
    expect(byName.filter(key => !NAMED_BY_A_NAME.has(key))).toEqual([]);
    expect(new Set(byName)).toEqual(new Set(NAMED_BY_A_NAME.keys()));
  });
});

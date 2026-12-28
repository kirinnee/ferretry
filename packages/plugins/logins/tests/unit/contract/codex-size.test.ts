/**
 * The size of a Codex Pro login (`contract/codex-size.ts`): only 5, 20 or "unknown" are taken, by hand in the file as well as through the
 * page, and a Claude login has no such size. Invented names.
 */
import { describe, expect, it } from 'bun:test';
import { CODEX_PLAN_WORDS, isOtherKnownCodexPlan, LoginFileSchema } from '../../../contract/index.ts';
import { credentialIssues, credentialOf } from '../../../daemon/lib/shared/credential.ts';

const file = (extra: Record<string, unknown>) =>
  LoginFileSchema.safeParse({ harness: 'codex', store: 'ferretry', ...extra });

describe('codexProSize in a login file', () => {
  it('takes 5, 20 and "unknown" and nothing else: 7, "20x" and 0 are refused', () => {
    for (const size of [5, 20, 'unknown']) expect(file({ codexProSize: size }).success).toBe(true);
    for (const size of [7, '20x', 0, 'big', true]) expect(file({ codexProSize: size }).success).toBe(false);
  });
  it('is refused in a sentence at a login that is not Codex', () => {
    const claude = credentialOf(LoginFileSchema.parse({ harness: 'claude-code', store: 'ferretry', codexProSize: 5 }));
    expect(credentialIssues(claude).join(' ')).toContain('"codexProSize" says how big a Codex Pro plan is');
    const codex = credentialOf(LoginFileSchema.parse({ harness: 'codex', store: 'ferretry', codexProSize: 20 }));
    expect(credentialIssues(codex)).toEqual([]);
  });
});

describe('isOtherKnownCodexPlan', () => {
  it('is true for a plan word we know that is not Pro, in any case, and false for Pro, no word and a word we do not know', () => {
    for (const word of CODEX_PLAN_WORDS.filter(each => each !== 'pro')) expect(isOtherKnownCodexPlan(word)).toBe(true);
    expect(isOtherKnownCodexPlan('PLUS')).toBe(true);
    for (const word of ['pro', 'Pro', undefined, '', 'zeta']) expect(isOtherKnownCodexPlan(word)).toBe(false);
  });
});

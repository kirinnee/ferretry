import { describe, expect, it } from 'bun:test';
import { HELD_SAVE_WORDS } from '@ferretry/kernel/contract';
import { parseSettingsText, renderSettingsText } from '../../../app/lib/settings-api.ts';
import {
  consentWords,
  heldWords,
  MERGE_CHOICES,
  MergeConsentAnswerSchema,
  mergeSummary,
} from '../../../app/features/project-setup/merging-model.ts';

const SHA = 'f'.repeat(40);

describe('merging model (owner, Q4)', () => {
  it('offers ask, ferrets may merge and never, in that order, with plain words', () => {
    expect(MERGE_CHOICES.map(choice => [choice.value, choice.label])).toEqual([
      ['ask', 'Ask me first'],
      ['always', 'Ferrets may merge'],
      ['never', 'Never'],
    ]);
    expect(mergeSummary(undefined)).toBe('Who may merge');
    expect(mergeSummary('always')).toBe('Ferrets may merge');
    expect(heldWords('always')).toBe(
      `${HELD_SAVE_WORDS} A lead may then merge without asking you; a topic set to Ask me first still asks.`,
    );
    expect(heldWords('never')).toBe(HELD_SAVE_WORDS);
    expect(heldWords('ask')).toBe(HELD_SAVE_WORDS);
  });

  it('words the consent in force with where it was written', () => {
    expect(consentWords({ repo: 'a/b', standing: null })).toBe(
      'Ferrets ask you before each merge, because the project says Ask me first.',
    );
    expect(consentWords({ repo: 'a/b', standing: null, note: 'GitHub could not be asked.' })).toBe(
      'GitHub could not be asked.',
    );
    expect(consentWords({ repo: 'a/b', standing: { kind: 'settings', value: 'never' } })).toContain('project setting');
    expect(consentWords({ repo: 'a/b', standing: { kind: 'settings', value: 'always' } })).toContain(
      'Ferrets may merge',
    );
    const line = consentWords({
      repo: 'a/b',
      standing: { kind: 'claude-md', path: 'CLAUDE.md', line: 12, text: 'Ferrets may merge pull requests.', sha: SHA },
    });
    expect(line).toContain('CLAUDE.md line 12');
    expect(line).toContain('shown and not read as a rule');
    expect(line).toContain('“Ferrets may merge pull requests.”');
    expect(line).toContain('ffffffff'.slice(0, 7));
    expect(line).toContain('default branch');
  });

  it('reads the daemon’s answer as far as it draws it, and refuses a shape that is not one', () => {
    expect(MergeConsentAnswerSchema.safeParse({ setting: 'ask', repos: [], more: 1 }).success).toBe(true);
    for (const bad of [
      { setting: 'yes', repos: [] },
      { setting: 'ask' },
      { setting: 'ask', repos: [{ repo: 'a/b', standing: { kind: 'owner-yes' } }] },
    ])
      expect(MergeConsentAnswerSchema.safeParse(bad).success).toBe(false);
  });
});

describe('the settings file with consent.merge', () => {
  it('reads and writes the key beside the others, keeping comments', () => {
    const text = '# mine\ndefaults:\n  runtime: "claude-opus"\n';
    const next = renderSettingsText({ defaults: { runtime: 'claude-opus' }, consent: { merge: 'never' } }, text);
    expect(next).toBe('# mine\ndefaults:\n  runtime: "claude-opus"\nconsent:\n  merge: "never"\n');
    expect(parseSettingsText(next).settings).toEqual({
      defaults: { runtime: 'claude-opus' },
      consent: { merge: 'never' },
    });
    const again = renderSettingsText({ defaults: { runtime: 'claude-opus' }, consent: { merge: 'ask' } }, next);
    expect(again).toContain('  merge: "ask"');
    expect(again.startsWith('# mine')).toBe(true);
  });
});

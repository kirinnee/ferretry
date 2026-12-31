/**
 * MERGING AS DATA (owner, Q4; no React, no calls): the three things a project can say about a ferret merging a pull
 * request, and how a consent that is in force is worded with WHERE IT WAS WRITTEN. Projects does not depend on `git-accounts`:
 * the status is its route called by key, and only the fields drawn here are read, so a daemon with Git accounts off
 * answers a refusal the screen states and nothing else changes.
 */
import { HELD_SAVE_WORDS } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { MERGE_CONSENT_SETTINGS, type MergeConsentSetting } from '../../../contract/index.ts';

export interface MergeChoice {
  readonly value: MergeConsentSetting;
  readonly label: string;
  readonly detail: string;
}

/** The choices, in the order the screen draws them. Plain words: what a ferret may do, not what a setting is called. */
export const MERGE_CHOICES: readonly MergeChoice[] = [
  {
    value: 'ask',
    label: 'Ask me first',
    detail:
      'A lead ferret asks you before each merge, unless you let the task’s topic run on its own. Helpers never merge.',
  },
  {
    value: 'always',
    label: 'Ferrets may merge',
    detail:
      'A lead ferret decides when to merge, with no question to you, and so does a project with nothing written. A topic you set to Ask me first still asks you. Helpers never merge. You confirm this once.',
  },
  {
    value: 'never',
    label: 'Never',
    detail: 'No ferret merges here, whatever else says. You can still merge from the pull request page.',
  },
];

/** What a project says about merging in one line, for a folded section. */
export const mergeSummary = (setting: MergeConsentSetting | undefined): string =>
  setting === undefined
    ? 'Who may merge'
    : (MERGE_CHOICES.find(choice => choice.value === setting)?.label ?? 'Who may merge');

/** What `always` is NOT, kept from the words this screen had before it took the shared ones (a consent sentence never goes away). */
const ALWAYS_CONSENT_WORDS = 'A lead may then merge without asking you; a topic set to Ask me first still asks.';

/**
 * Said when the daemon holds the owner's merging choice for the owner's own confirm: the shared held words, and for
 * `always` (standing consent) what it still does not allow. `never` and `ask` take only the shared words.
 */
export const heldWords = (setting: MergeConsentSetting): string =>
  setting === 'always' ? `${HELD_SAVE_WORDS} ${ALWAYS_CONSENT_WORDS}` : HELD_SAVE_WORDS;

const SourceSchema = z.discriminatedUnion('kind', [
  z.looseObject({ kind: z.literal('settings'), value: z.enum(['always', 'never']) }),
  z.looseObject({
    kind: z.literal('claude-md'),
    path: z.string().min(1),
    line: z.number().int().positive(),
    text: z.string().min(1),
    sha: z.string().min(7),
  }),
]);

/** `GET /v1/git-accounts/merge-consent/:project`, read as far as this screen draws it. */
export const MergeConsentAnswerSchema = z.looseObject({
  setting: z.enum(MERGE_CONSENT_SETTINGS),
  repos: z.array(
    z.looseObject({
      repo: z.string().min(1),
      standing: SourceSchema.nullable(),
      note: z.string().optional(),
    }),
  ),
  /** Repositories past the answer's cut, not listed. */
  notListed: z.number().int().positive().optional(),
});
export type MergeConsentAnswer = z.infer<typeof MergeConsentAnswerSchema>;
export type MergeConsentRow = MergeConsentAnswer['repos'][number];

/**
 * The consent in force for one repository, with its source: a project setting, or the CLAUDE.md line (the line itself and
 * the commit it was read at, since a ferret can edit the file and the owner should see which words count).
 */
export function consentWords(row: MergeConsentRow): string {
  const source = row.standing;
  if (source === null) return row.note ?? 'Ferrets ask you before each merge, because the project says Ask me first.';
  if (source.kind === 'settings')
    return source.value === 'never'
      ? 'No ferret merges here. This is the project setting.'
      : 'Ferrets may merge: a lead decides when, with no question to you; a topic you set to Ask me first still asks. This is the project setting, or nothing written.';
  return `A line of the repository, shown and not read as a rule: ${source.path} line ${source.line}, “${source.text}”, at commit ${source.sha.slice(0, 7)} on the default branch. It changes nothing: the project setting and your topics decide whether you are asked.`;
}

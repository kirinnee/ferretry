/**
 * MERGING AS DATA (owner, Q4; no React, no calls): the three things a project can say about a ferret merging a pull
 * request, and how a consent that is in force is worded with WHERE IT WAS WRITTEN. Projects does not depend on `git-accounts`:
 * the status is its route called by key, and only the fields drawn here are read, so a daemon with Git accounts off
 * answers a refusal the screen states and nothing else changes.
 */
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
    label: 'Ask me',
    detail:
      'A lead ferret asks you before each merge, unless you let the task’s topic run on its own. Helpers never merge.',
  },
  {
    value: 'always',
    label: 'Ferrets may merge',
    detail:
      'Standing consent, shown here. It lets nothing merge by itself: a lead still needs your yes, or a topic that runs on its own. Helpers never merge. You confirm this once.',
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

/** Said when the owner saved `always` and the daemon holds it for the owner's own confirm. */
export const HELD_WORDS =
  'This marks merging as standing consent here, so it waits for your confirm. It lets no ferret merge by itself: a lead still needs your yes, or a topic that runs on its own. Open Settings › Config files to approve it.';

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
});
export type MergeConsentAnswer = z.infer<typeof MergeConsentAnswerSchema>;
export type MergeConsentRow = MergeConsentAnswer['repos'][number];

/**
 * The consent in force for one repository, with its source: a project setting, or the CLAUDE.md line (the line itself and
 * the commit it was read at, since a ferret can edit the file and the owner should see which words count).
 */
export function consentWords(row: MergeConsentRow): string {
  const source = row.standing;
  if (source === null) return row.note ?? 'Ferrets ask you before each merge.';
  if (source.kind === 'settings')
    return source.value === 'never'
      ? 'No ferret merges here. This is the project setting.'
      : 'Ferrets may merge, as standing consent: a lead still needs your yes, or a topic that runs on its own. This is the project setting.';
  return `Standing consent, not a grant: ${source.path} line ${source.line}, “${source.text}”, at commit ${source.sha.slice(0, 7)} on the default branch. A lead still needs your yes, or a topic that runs on its own.`;
}

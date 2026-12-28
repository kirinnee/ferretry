/**
 * THE PAGE "GitHub" (Settings of the computer): what ferrets may do on GitHub, row by row, as the person sees and sets it. The rows,
 * their start values and their names are `gh-acts.ts`; what is saved is `gh-settings.ts`; this file only says how the page groups
 * them, which words each row may stand at, the amber sentence that goes with a row that is On, and what the two routes carry.
 *
 * Pure, and in the contract: the page draws from it and the route answers with it, so the two can never disagree about a row.
 */
import { z } from 'zod';
import { type ActSetting, GH_ROWS, type GhRow, type GhRules, onlyLooks } from './gh-acts.ts';
import { ACT_SETTINGS, loosestOf } from './gh-settings.ts';

export interface GhGroup {
  readonly id: 'visible' | 'undone' | 'everyday' | 'looking';
  readonly title: string;
  readonly rows: readonly GhRow[];
}

/** Order and groups are natalie's second drawing (Dec 26, 11:07 PM): every row of the table stands in exactly one. */
export const GH_GROUPS: readonly GhGroup[] = [
  {
    id: 'visible',
    title: 'Changes others can see',
    rows: ['merge', 'workflow', 'release', 'repository', 'variable', 'secret', 'gist', 'project'],
  },
  { id: 'undone', title: 'Cannot be undone', rows: ['delete'] },
  { id: 'everyday', title: 'Everyday', rows: ['work', 'draft', 'branch', 'label'] },
  { id: 'looking', title: 'Only looking', rows: ['read', 'lists', 'settings', 'variables', 'secrets'] },
];

/** The rows the file can hold: every row but `merge`, which its own gate decides until it has a setting here. */
export const SETTABLE_ROWS = (Object.keys(GH_ROWS) as GhRow[]).filter(row => row !== 'merge') as [GhRow, ...GhRow[]];

/**
 * The words a row is drawn with, in the order they stand. A word a row does not have is not drawn:
 * - the row that looks only has Off and On (a question for each look would be pressed away blindly);
 * - deleting has no On;
 * - merge has no choice yet: its own gate decides.
 */
export function choicesOf(row: GhRow): readonly ActSetting[] {
  if (row === 'merge' || ON_NOTHING.has(row)) return [];
  if (onlyLooks([row])) return ['off', 'on'];
  return ACT_SETTINGS.filter(setting => setting !== 'on' || loosestOf(row) === 'on');
}

/** One line under a row's name, only where it holds something one would not guess. */
export const SMALL_LINES: Readonly<Partial<Record<GhRow, string>>> = {
  merge: 'Its own gate decides, as before.',
  delete: 'Everything a ferret can delete.',
};

/**
 * Rows whose `gh` COMMAND does not run even at On today (their flags are listed nowhere, `gh-flags.ts`): only the `gh api` form runs.
 * The page says so under the row, and drops this line the day the command is opened (piece 3), so it never claims what On cannot do.
 */
export const ON_NOT_YET: ReadonlySet<GhRow> = new Set(['secret']);
export const ON_NOT_YET_WORDS = 'On works only for a gh api request; the gh secret set command is not open yet.';
/**
 * Rows where nothing a ferret does is allowed yet, whatever the word: no command of the row is open, and a ferret's write must name a
 * repository of its project (`push-check/gh-write.ts`), so not even gh api runs. The page offers no choice there: it says so.
 */
export const ON_NOTHING: ReadonlySet<GhRow> = new Set(['repository', 'gist', 'project']);
export const ON_NOTHING_WORDS = 'Not open yet: a ferret cannot do this on GitHub.';

/** The amber sentence under a row, shown only while the row stands at On. */
export const RISK_WORDS: Readonly<Partial<Record<GhRow, string>>> = {
  workflow: 'A workflow can publish, and it can cost minutes.',
  release: 'Everybody who can see the repository sees it at once.',
  secret: 'Everybody who can push to this repository can read it, ferrets too.',
  gist: 'Everybody with the link can read it, and a public one can be found.',
};

/** What a row stands at for a ferret right now: the person's word, the start value, or closed when the file cannot be read. */
export function standingOf(row: GhRow, rules: GhRules): ActSetting {
  if (row === 'merge') return 'ask';
  if (rules.damaged && !onlyLooks([row])) return 'off';
  return rules.rows[row] ?? GH_ROWS[row].start;
}

const Etag = z.string().min(1).max(200);
const Setting = z.enum(ACT_SETTINGS);
const RowWords = z.enum(SETTABLE_ROWS);

/** What the page reads: every row as it stands, the file's state, and what waits for the owner. Never the text of the file. */
export const GhActsViewSchema = z.strictObject({
  etag: Etag,
  rows: z.record(z.enum(Object.keys(GH_ROWS) as [GhRow, ...GhRow[]]), Setting),
  /** The file is there, does not check, and nothing of it is in effect: every row that writes is closed. */
  damaged: z.boolean(),
  /** The file does not check; the version before it (or the start values) stands. */
  problem: z.boolean(),
  /** What waits for the owner to confirm, as sentences: only what a change loosens. */
  waiting: z.array(z.string()),
});
export type GhActsView = z.infer<typeof GhActsViewSchema>;

/**
 * One press: ONE row to ONE word. `from` is what the row stood at when the person began, `etag` the file they read: a row that
 * moved since is a 409 and nothing is written. A word the row cannot have is refused (deleting has no On).
 */
export const GhActSaveSchema = z
  .strictObject({ row: RowWords, setting: Setting, etag: Etag, from: Setting })
  .superRefine((body, context) => {
    if (body.setting === 'on' && loosestOf(body.row) !== 'on')
      context.addIssue({
        code: 'custom',
        path: ['setting'],
        message: `"${GH_ROWS[body.row].name}" cannot be set to On.`,
      });
  });
export type GhActSave = z.infer<typeof GhActSaveSchema>;

/** What a press came to: the page as it stands after it, and whether the change is in effect or waits for the passkey. */
export const GhActSaveAnswerSchema = GhActsViewSchema.extend({ outcome: z.enum(['applied', 'pending']) });
export type GhActSaveAnswer = z.infer<typeof GhActSaveAnswerSchema>;

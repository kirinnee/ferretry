/**
 * WHAT A PERSON CHOSE FOR EACH ROW of the GitHub table (`gh-acts.ts`): Off, Ask me or On. A row nobody touched stands at its start
 * value, so the file holds only what was changed and a row added later arrives at its own start.
 *
 * "Looser" is always judged on the value IN EFFECT: a row the file does not name counts as its start value, on both sides of a
 * change. So deleting a line, the `acts` key or the whole file is a loosening when it takes a row from Off to its start.
 *
 * Pure, and in the contract: the guard, the sentences, the config file and the page all read these.
 */
import { z } from 'zod';
import { type ActSetting, GH_ROWS, type GhRow, type GhRules, type RowSettings } from './gh-acts.ts';

export const ACT_SETTINGS = ['off', 'ask', 'on'] as const satisfies readonly ActSetting[];
const ROW_NAMES = Object.keys(GH_ROWS) as [GhRow, ...GhRow[]];

/** Deleting what is on GitHub has no "On": the most a person can allow is that a ferret ASKS, and what is deleted is gone. */
const NO_ON: ReadonlySet<GhRow> = new Set(['delete']);

/** The loosest a row may be set. */
export const loosestOf = (row: GhRow): ActSetting => (NO_ON.has(row) ? 'ask' : 'on');

const ORDER: Readonly<Record<ActSetting, number>> = { off: 0, ask: 1, on: 2 };

/** What a row stands at: the person's choice, else its start value. */
export const settingOf = (row: GhRow, settings: RowSettings): ActSetting => settings[row] ?? GH_ROWS[row].start;

/** Whether `next` lets a ferret do more than `before` did (Off → Ask me → On): the direction that is held for the owner. */
export const isLooser = (before: ActSetting, next: ActSetting): boolean => ORDER[next] > ORDER[before];

const MERGE_WORDS =
  'A merge is decided by its own gate, so it has no row here yet. Take the "merge" line out; Ask me is what it stands at.';

/** `acts` in `config/git-accounts.yaml`: a row name and its setting. A row that has no On refuses one; `merge` is not set here yet. */
export const GhActsSchema = z.partialRecord(z.enum(ROW_NAMES), z.enum(ACT_SETTINGS)).superRefine((acts, context) => {
  if (acts.merge !== undefined) context.addIssue({ code: 'custom', path: ['merge'], message: MERGE_WORDS });
  for (const [row, setting] of Object.entries(acts) as [GhRow, ActSetting][])
    if (row !== 'merge' && isLooser(loosestOf(row), setting))
      context.addIssue({ code: 'custom', path: [row], message: `"${GH_ROWS[row].name}" cannot be set to On.` });
});

const WORDS: Readonly<Record<ActSetting, string>> = { off: 'Off', ask: 'Ask me', on: 'On' };

/** The rows a change loosens, each as a sentence naming the row and from what to what (the owner reads it where they confirm). */
export function loosenedRows(before: RowSettings | undefined, after: RowSettings | undefined): readonly string[] {
  return ROW_NAMES.flatMap(row => {
    const was = settingOf(row, before ?? {});
    const now = settingOf(row, after ?? {});
    return isLooser(was, now)
      ? [`"${GH_ROWS[row].name}" goes from ${WORDS[was]} to ${WORDS[now]} for ferrets on GitHub`]
      : [];
  });
}

/** What the file is, as the kernel reports it. */
export interface GhFileStatus {
  readonly state: 'absent' | 'valid' | 'invalid' | 'held';
  /** Whether some version (the file, or its last good one) is in effect. */
  readonly inEffect: boolean;
}

/**
 * THE RULES FOR A RUN, from the file in effect and its state.
 * - no file, or a good one: the file's rows over the start values;
 * - a broken file with a last good version: the TIGHTER of that version and the start value, row by row, until the file is whole;
 * - a broken file with nothing in effect (damage): every row that writes is closed, the rows that only look stand as they start.
 */
export function ghRulesOf(acts: RowSettings | undefined, status: GhFileStatus): GhRules {
  if (status.state === 'invalid' && !status.inEffect) return { rows: {}, damaged: true };
  if (status.state !== 'invalid') return { rows: acts ?? {}, damaged: false };
  const tighter: Partial<Record<GhRow, ActSetting>> = {};
  for (const row of ROW_NAMES) {
    const kept = settingOf(row, acts ?? {});
    const start = GH_ROWS[row].start;
    tighter[row] = isLooser(start, kept) ? start : kept;
  }
  return { rows: tighter, damaged: false };
}

/** Said when a closed row is closed because the file cannot be read, never for a row somebody chose. */
export const damagedWords = (row: GhRow): string =>
  `Refused: "${GH_ROWS[row].name}" is closed because Ferretry cannot read its GitHub settings (config/git-accounts.yaml). Ask the person to fix the file.`;

/**
 * THE ROWS of a tool with a login (point 129): for each kind of act, what a person chose, Off, Ask me or On. A row nobody touched
 * stands at its start value, so the file holds only what was changed and a row added later arrives at its own start.
 *
 * "Looser" is judged on the value IN EFFECT on both sides of a change (a missing line counts as its start value), so deleting a
 * line or the whole `acts` key is a loosening when it takes a row from Off to its start. Pure, and in the contract: the check,
 * the sentences, the config file and the page all read these.
 */
import { z } from 'zod';
import { ACT_KINDS, type ActKind, NEVER_ON_KINDS } from './kinds.ts';

/**
 * The tools that get rows and a question: a login that reaches something real. By the program the package declares (its `bin`);
 * a tool that wraps one of these under another name is not seen (a declared gap). Every other tool runs as it always did.
 */
export const GUARDED_PROGRAMS = ['kubectl', 'helm', 'argocd', 'aws', 'gcloud', 'az', 'terraform'] as const;
export type GuardedProgram = (typeof GUARDED_PROGRAMS)[number];
export const isGuardedProgram = (program: string): program is GuardedProgram =>
  (GUARDED_PROGRAMS as readonly string[]).includes(program);

export const ROW_SETTINGS = ['off', 'ask', 'on'] as const;
export type RowSetting = (typeof ROW_SETTINGS)[number];

/** The sensible default (Kirin, 2026-12-28): looks go, everything else asks. */
export const ROW_START: Readonly<Record<ActKind, RowSetting>> = {
  look: 'on',
  change: 'ask',
  unknown: 'ask',
  keys: 'ask',
  delete: 'ask',
};

/** Keys, deletes and an unknown word are never On: the most a person can allow is that a ferret ASKS. */
export const loosestOf = (kind: ActKind): RowSetting => (kind === 'look' || kind === 'change' ? 'on' : 'ask');

/** What a person chose, by row. A row not named stands at its start value. */
export type RowSettings = Readonly<Partial<Record<ActKind, RowSetting>>>;

const ORDER: Readonly<Record<RowSetting, number>> = { off: 0, ask: 1, on: 2 };
/** Whether `next` lets a ferret do more than `before` did (Off → Ask me → On): the direction that is held for the owner. */
export const isLooser = (before: RowSetting, next: RowSetting): boolean => ORDER[next] > ORDER[before];

/** What a row stands at: the person's choice, else its start value. */
export const settingOf = (kind: ActKind, settings: RowSettings | undefined): RowSetting =>
  settings?.[kind] ?? ROW_START[kind];

const ROW_SCHEMA = z.enum(ROW_SETTINGS);
/** `acts` of one install: a row name and its setting. A row that has no On refuses one. */
export const ToolActsSchema = z
  .partialRecord(z.enum(ACT_KINDS), ROW_SCHEMA)
  .superRefine((acts: RowSettings, context) => {
    for (const kind of NEVER_ON_KINDS.concat('unknown')) {
      const setting = acts[kind];
      if (setting !== undefined && isLooser(loosestOf(kind), setting))
        context.addIssue({ code: 'custom', path: [kind], message: `"${ROW_NAMES[kind]}" cannot be set to On.` });
    }
  });

/** The row's name in the person's words (the page, the question's title, the sentences). */
export const ROW_NAMES: Readonly<Record<ActKind, string>> = {
  look: 'Look at things',
  keys: 'Read passwords and keys',
  change: 'Change things',
  delete: 'Delete things',
  unknown: 'Any other word of this tool',
};

const WORDS: Readonly<Record<RowSetting, string>> = { off: 'Off', ask: 'Ask me', on: 'On' };

/** The rows a change loosens, each as a sentence naming the row and from what to what (the owner reads it where they confirm). */
export function loosenedActs(
  before: RowSettings | undefined,
  after: RowSettings | undefined,
  label: string,
): readonly string[] {
  return ACT_KINDS.flatMap(kind => {
    const was = settingOf(kind, before);
    const now = settingOf(kind, after);
    return isLooser(was, now) ? [`"${ROW_NAMES[kind]}" goes from ${WORDS[was]} to ${WORDS[now]} for ${label}`] : [];
  });
}

/** What the table and the person's rows together say about one command. */
export type Decision = 'run' | 'ask' | 'off';

/** `off` = the person turned this off, `on` = it runs, `ask` = a question first. */
export function decide(kind: ActKind, settings: RowSettings | undefined): Decision {
  const setting = settingOf(kind, settings);
  return setting === 'on' ? 'run' : setting;
}

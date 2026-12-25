/**
 * WHAT A FERRET DOES AFTER ITS CONTEXT IS COMPACTED (c58-o13, owner words on !A527: "inject compaction rule to include
 * agenda, tasks features so that they KNOW to re-absorb all the current task and agenda").
 *
 * A compaction keeps a summary and drops the rest, so a ferret can lose its assigned task, its board task, its open
 * agenda items, its topics and the messages it still owes a reply to. These are the two texts every harness hands its ferret, written
 * once: Claude prints them from hooks (`plugin-claude-code`), Codex carries them in its compact prompt (`plugin-codex`).
 *
 * Core's own words name only core verbs. A ferret's board task is Board's: while Board is on (the `work` switch) it hands
 * the launch a `compaction` part ({@link CompactionExtras}, in Board's own words) and the texts below carry them; with
 * Board off no verb the switch can turn off is named. The verbs are the ones the 5.0 CLI manifests declare. `%s` stands
 * for the ferret's session id (`FY_SESSION_ID`, which every launch hands the pane); each harness fills it in its own way.
 */

import type { LaunchPart } from './kinds/launch.ts';
import {
  FERRET_CHANNEL_FOLDER,
  FERRET_SESSIONS_FOLDER,
  FERRET_TURNS_FOLDER,
  ferretTurnFile,
  ferretTurnFileName,
} from './sessions-root.ts';

/** The session id placeholder in {@link COMPACTION_REABSORB_LINES}: a `printf` conversion, replaced by the harness. */
export const COMPACTION_SESSION_PLACEHOLDER = '%s';

/**
 * The placeholder for the ferret's own session folder (absolute), where its turn documents and queued messages are files it may
 * read. Each harness fills it its own way: Claude's hook from `FY_HOME` and `FY_SESSION_ID`, Codex's prompt from the launch's readable
 * folders. `fy logs --turn` is not how a ferret reads its first turn again: the reader finds a turn only where the transcript says
 * one STARTED, which Claude's does not, and counts from zero where Codex's does.
 */
export const COMPACTION_FOLDER_PLACEHOLDER = '%F';

const FOLDER = COMPACTION_FOLDER_PLACEHOLDER;

/**
 * The assignment item: the first turn is a file in the ferret's own session folder. After a `/clear` the ferret also does not know what it
 * already did, so it is told to look at its branch, PR and messages before it starts the work again.
 */
const assignmentItem = (cause: ContextLoss): string =>
  `Your assignment: read the file \`${FOLDER}/${ferretTurnFile(1)}\` if it is there (it is your first turn and names what to do) and follow it.${cause === 'clear' ? ' It may be done already, in part or whole: look at your branch, PR and messages first.' : ''}`;

/** The owed-messages item. After a `/clear` the transcript is the NEW conversation, so the long messages sent since are named as files. */
const owedItem = (cause: ContextLoss): string =>
  cause === 'clear'
    ? `Messages you still owe a reply to: the long ones sent to you are files, \`${FOLDER}/${FERRET_TURNS_FOLDER}/${ferretTurnFileName(2)}\` and any later turn, and \`${FOLDER}/${FERRET_CHANNEL_FOLDER}/queued-*.md\` if that folder exists (list them, read the newest first); \`fy transcript %s --tail\` shows only what came after the clear, and short messages sent before it are not listed anywhere. If you have a lead, tell your lead that your context was cleared. Answer with \`fy reply <id> <text>\`.`
    : 'Messages you still owe a reply to: `fy transcript %s --tail`, then answer with `fy reply <id> <text>`.';

/**
 * What a plugin adds to the two texts while it is on, in its own words (Board: a ferret's task, which the `work` switch
 * can turn off). It reaches a launch as the `compaction` launch part, so a harness composes the texts for THIS launch;
 * core owns the frame and never a plugin's words.
 */
export interface CompactionExtras {
  /** One more thing to take back in after a compaction, without its number (core numbers the list). */
  readonly reabsorb: string;
  /** One more thing the summary must keep, as a phrase that fits a list separated by `;`. */
  readonly keep: string;
  /** What the ferret is told it will read again, as a phrase that fits `the assignment, <reread>, the agenda`. */
  readonly reread: string;
}

/** The additions a launch's parts carry (the last `compaction` part wins), or none. */
export const compactionExtrasOf = (parts: readonly LaunchPart[]): CompactionExtras | undefined => {
  const part = parts.findLast(candidate => candidate.kind === 'compaction');
  return part === undefined || part.kind !== 'compaction'
    ? undefined
    : { reabsorb: part.reabsorb, keep: part.keep, reread: part.reread };
};

/**
 * What cleared the ferret's context: a compaction (it keeps a summary) or `/clear` (it keeps nothing). The lines say which, so the first
 * sentence is true; everything after it is the same, because the ferret owes the same things either way.
 */
export type ContextLoss = 'compact' | 'clear';

/** The first sentence of the re-read text, true for the cause. `%s` is the session id. */
const compactionOpening = (cause: ContextLoss): string =>
  cause === 'clear'
    ? 'Your context was cleared, so all of your earlier context is gone. This is session %s.'
    : 'You were just compacted, so part of your earlier context is gone. This is session %s.';

/** The re-read lines for one launch, the placeholder still in them: core's, with a plugin's item after the assignment. */
export const compactionReabsorbTemplate = (
  extras?: CompactionExtras,
  cause: ContextLoss = 'compact',
): readonly string[] => [
  compactionOpening(cause),
  'Before you continue, take back in everything you still owe:',
  ...[
    assignmentItem(cause),
    ...(extras === undefined ? [] : [extras.reabsorb]),
    'Your rules and topics, if you have any: `fy agenda all` prints your rules in force and your topics with every open item on one page; `fy agenda rules` prints the rules alone; `fy topic ls` marks yours; `fy topic show <id>` for each of yours, `fy topic agenda show <id>` for each item.',
    'Your other open agenda items: `fy agenda ls`, then `fy agenda show <id>` for each.',
    owedItem(cause),
  ].map((item, at) => `${at + 1}. ${item}`),
  'Then carry on with your next step. Do not ask the owner for what your assignment or agenda already says.',
];

/**
 * The re-read lines when Ferretry prints the ferret's topics and items itself (`fy agenda all`): the same text, cut in two
 * where the page goes, with the two items the page replaces (topics, other items) said in one. The harness prints
 * `before`, then the page, then `after`; when the page cannot be had it prints {@link compactionReabsorbTemplate} instead.
 */
export const compactionPageTemplate = (
  extras?: CompactionExtras,
  cause: ContextLoss = 'compact',
): { readonly before: readonly string[]; readonly after: readonly string[] } => {
  const items = [
    assignmentItem(cause),
    ...(extras === undefined ? [] : [extras.reabsorb]),
    'Your rules, topics and open agenda items are printed below, as of now; `fy agenda all` prints them again, `fy agenda rules` prints the rules alone.',
    owedItem(cause),
  ].map((item, at) => `${at + 1}. ${item}`);
  return {
    before: [
      compactionOpening(cause),
      'Before you continue, take back in everything you still owe:',
      ...items.slice(0, -1),
    ],
    after: [
      items.at(-1) as string,
      'Then carry on with your next step. Do not ask the owner for what your assignment or agenda already says.',
    ],
  };
};

/** What the summary of a compaction must keep, for one launch. */
export const compactionKeepLines = (extras?: CompactionExtras): readonly string[] => [
  `When you summarise this conversation, keep: your assignment and how far you are;${extras === undefined ? '' : ` ${extras.keep};`} your topic ids and open agenda item ids; the rules in force from the owner (their ids and words);`,
  'every message you still owe a reply to and who sent it; and the branch and PR links you own. After the compaction',
  `you will be told to read ${['the assignment', ...(extras === undefined ? [] : [extras.reread]), 'the agenda', 'the rules'].join(', ')} and the owed messages again, so the summary must name where each one is.`,
];

/** What the ferret reads again after a compaction with nothing added (every plugin off). */
export const COMPACTION_REABSORB_LINES = compactionReabsorbTemplate();

/** What the summary of a compaction must keep with nothing added (every plugin off). */
export const COMPACTION_KEEP_LINES = compactionKeepLines();

/** The re-read lines with the placeholder replaced by `session`. */
export const compactionReabsorbLines = (
  session: string,
  extras?: CompactionExtras,
  folder?: string,
): readonly string[] =>
  compactionReabsorbTemplate(extras).map(line =>
    line
      .replaceAll(COMPACTION_FOLDER_PLACEHOLDER, folder ?? `<your Ferretry home>/${FERRET_SESSIONS_FOLDER}/${session}`)
      .replaceAll(COMPACTION_SESSION_PLACEHOLDER, session),
  );

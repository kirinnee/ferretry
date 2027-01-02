/**
 * WHAT A FERRET DOES AFTER ITS CONTEXT IS COMPACTED (c58-o13, owner words on !A527: "inject compaction rule to include
 * agenda, tasks features so that they KNOW to re-absorb all the current task and agenda").
 *
 * A compaction keeps a summary and drops the rest, so a ferret can lose its assigned task, its board task, its open
 * agenda items, its topics and the messages it still owes a reply to. These are the two texts every harness hands its ferret, written
 * once: Claude prints them from hooks (`plugin-claude-code`), Codex carries them in its compact prompt (`plugin-codex`).
 *
 * CORE NAMES NO PLUGIN. What a ferret has to read again of its tasks, its agenda or its topics is said by the plugin that has them, in its own
 * words, as a `compaction` launch part ({@link CompactionExtras}), and only to a ferret it concerns: a plugin that is off says nothing here, as it
 * says nothing in the start text. Core has the frame, the assignment and the messages the ferret owes a reply to. {@link COMPACTION_SESSION_PLACEHOLDER} stands for the ferret's
 * session id (`FY_SESSION_ID`, which every launch hands the pane); each harness fills it in its own way.
 */

import type { LaunchPart } from './kinds/launch.ts';
import {
  FERRET_CHANNEL_FOLDER,
  FERRET_SESSIONS_FOLDER,
  FERRET_TURNS_FOLDER,
  ferretTurnFile,
  ferretTurnFileName,
} from './sessions-root.ts';

/**
 * The session id placeholder in {@link COMPACTION_REABSORB_LINES}, replaced by the harness. It and the folder's are private-use characters, which no
 * rule of the owner and no plugin's words may hold: everything else in a line is literal, whatever quote or percent sign it has.
 */
export const COMPACTION_SESSION_PLACEHOLDER = '\uE0F0';

/**
 * The placeholder for the ferret's own session folder (absolute), where its turn documents and queued messages are files it may
 * read. Each harness fills it its own way: Claude's hook from `FY_HOME` and `FY_SESSION_ID`, Codex's prompt from the launch's readable
 * folders. `fy logs --turn` is not how a ferret reads its first turn again: the reader finds a turn only where the transcript says
 * one STARTED, which Claude's does not, and counts from zero where Codex's does.
 */
export const COMPACTION_FOLDER_PLACEHOLDER = '\uE0F1';

const FOLDER = COMPACTION_FOLDER_PLACEHOLDER;
const SESSION = COMPACTION_SESSION_PLACEHOLDER;

/**
 * The assignment item: the first turn is a file in the ferret's own session folder. After a `/clear` the ferret also does not know what it
 * already did, so it is told to look at its branch, PR and messages before it starts the work again.
 */
const assignmentItem = (cause: ContextLoss): string =>
  `Your assignment: read the file \`${FOLDER}/${ferretTurnFile(1)}\` if it is there (it is your first turn and names what to do) and follow it.${cause === 'clear' ? ' It may be done already, in part or whole: look at your branch, PR and messages first.' : ''}`;

/** The owed-messages item. After a `/clear` the transcript is the NEW conversation, so the long messages sent since are named as files. */
const owedItem = (cause: ContextLoss): string =>
  cause === 'clear'
    ? `Messages you still owe a reply to: the long ones sent to you are files, \`${FOLDER}/${FERRET_TURNS_FOLDER}/${ferretTurnFileName(2)}\` and any later turn, and \`${FOLDER}/${FERRET_CHANNEL_FOLDER}/queued-*.md\` if that folder exists (list them, read the newest first); \`fy transcript ${SESSION} --tail\` shows only what came after the clear, and short messages sent before it are not listed anywhere. If you have a lead, tell your lead that your context was cleared. Answer with \`fy reply <id> <text>\`.`
    : `Messages you still owe a reply to: \`fy transcript ${SESSION} --tail\`, then answer with \`fy reply <id> <text>\`.`;

/**
 * What a plugin adds to the two texts while it is on, in its own words. It reaches a launch as a `compaction` launch part, one for each thing to
 * read again, so a harness composes the texts for THIS launch; core owns the frame and never a plugin's words.
 */
export interface CompactionExtras {
  /** One more thing to take back in after a compaction, without its number (core numbers the list). */
  readonly reabsorb: string;
  /** One more thing the summary must keep, as a phrase that fits a list separated by `;`. */
  readonly keep?: string;
  /** What the ferret is told it will read again, as a phrase that fits `the assignment, <reread>, <reread>`. */
  readonly reread?: string;
  /**
   * The words in place of `reabsorb` where Ferretry prints the page of `fy agenda all` itself, right below the list; empty = the page says it whole.
   * The page is asked for only in a launch where a part has words here.
   */
  readonly page?: string;
  /** Its place in the lists, small first; parts with the same one stand as they came. Board's task is 10, the agenda 50. */
  readonly order?: number;
  /**
   * Ferretry adds the map itself (`fy map`): one list of everything the ferret holds, its rules among them. In a launch where a part says so the two
   * texts are the map's ({@link compactionHasMap}) and nobody's list of things to read again is printed; the lists stay for when no map can be had.
   */
  readonly map?: true;
  /** This part says how the ferret reads its rules. In a launch where none does, core prints the rules in force themselves (`standing-rules.ts`). */
  readonly says?: 'rules';
}

/** The additions a launch's parts carry, in their order. */
export const compactionExtrasOf = (parts: readonly LaunchPart[]): readonly CompactionExtras[] =>
  parts
    .flatMap(part => {
      if (part.kind !== 'compaction') return [];
      const { kind: _, ...extras } = part;
      return [extras];
    })
    .toSorted((one, other) => (one.order ?? 0) - (other.order ?? 0));

/** Whether this launch has the map. */
export const compactionHasMap = (extras: readonly CompactionExtras[] = []): boolean =>
  extras.some(extra => extra.map === true);

/** What the summary is for when the map comes beside it: the work, for everything else the ferret holds is added by Ferretry. */
const MAP_KEEP_LINE =
  'The map is added for you, do not repeat it. Summarise the work in progress, and name anything missing on the map.';

/** What stands above the map. After a `/clear` there is no summary, so the ferret is told that its work may be done in part. */
export const compactionMapOpening = (cause: ContextLoss): string =>
  cause === 'clear'
    ? 'Your context was cleared. The work may be done in part: look at your branch and your first message before you start.'
    : 'You were just compacted. This is everything you hold:';

/** What a harness that can add nothing after a compaction asks for: the ferret gets the map itself. */
export const MAP_FIRST_STEP = 'First step, before anything else: run `fy map`. It lists everything you hold.';

/**
 * What cleared the ferret's context: a compaction (it keeps a summary) or `/clear` (it keeps nothing). The lines say which, so the first
 * sentence is true; everything after it is the same, because the ferret owes the same things either way.
 */
export type ContextLoss = 'compact' | 'clear';

/** The first sentence of the re-read text, true for the cause. {@link COMPACTION_SESSION_PLACEHOLDER} is the session id. */
const compactionOpening = (cause: ContextLoss): string =>
  cause === 'clear'
    ? `Your context was cleared, so all of your earlier context is gone. This is session ${SESSION}.`
    : `You were just compacted, so part of your earlier context is gone. This is session ${SESSION}.`;

const HEAD = 'Before you continue, take back in everything you still owe:';
const GO_ON = 'Then carry on with your next step. Do not ask the owner for what you have just read.';

const numbered = (items: readonly string[]): readonly string[] =>
  items.filter(item => item !== '').map((item, at) => `${at + 1}. ${item}`);

/** The re-read lines for one launch, the placeholder still in them: the assignment, each plugin's items, the messages owed. */
export const compactionReabsorbTemplate = (
  extras: readonly CompactionExtras[] = [],
  cause: ContextLoss = 'compact',
): readonly string[] => [
  compactionOpening(cause),
  HEAD,
  ...numbered([assignmentItem(cause), ...extras.map(extra => extra.reabsorb), owedItem(cause)]),
  GO_ON,
];

/**
 * The re-read lines when Ferretry prints the ferret's topics and items itself (`fy agenda all`): the same text, cut in two
 * where the page goes, with what the page replaces said short (`CompactionExtras.page`). The harness prints
 * `before`, then the page, then `after`; when the page cannot be had it prints {@link compactionReabsorbTemplate} instead.
 * `undefined` in a launch where no plugin has a page: none is asked for.
 */
export const compactionPageTemplate = (
  extras: readonly CompactionExtras[] = [],
  cause: ContextLoss = 'compact',
): { readonly before: readonly string[]; readonly after: readonly string[] } | undefined => {
  if (!extras.some(extra => (extra.page ?? '') !== '')) return undefined;
  const items = numbered([
    assignmentItem(cause),
    ...extras.map(extra => extra.page ?? extra.reabsorb),
    owedItem(cause),
  ]);
  return {
    before: [compactionOpening(cause), HEAD, ...items.slice(0, -1)],
    after: [items.at(-1) as string, GO_ON],
  };
};

/** What the summary of a compaction must keep, for one launch. */
export const compactionKeepLines = (extras: readonly CompactionExtras[] = []): readonly string[] =>
  compactionHasMap(extras) ? [MAP_KEEP_LINE] : keepList(extras);

const keepList = (extras: readonly CompactionExtras[]): readonly string[] => [
  `When you summarise this conversation, keep: ${['your assignment and how far you are', ...extras.flatMap(extra => extra.keep ?? [])].join('; ')};`,
  'every message you still owe a reply to and who sent it; and the branch and PR links you own. After the compaction',
  `you will be told to read ${['the assignment', ...extras.flatMap(extra => extra.reread ?? [])].join(', ')} and the owed messages again, so the summary must name where each one is.`,
];

/** What the ferret reads again after a compaction with nothing added (every plugin off). */
export const COMPACTION_REABSORB_LINES = compactionReabsorbTemplate();

/** What the summary of a compaction must keep with nothing added (every plugin off). */
export const COMPACTION_KEEP_LINES = compactionKeepLines();

/** The re-read lines with the placeholder replaced by `session`. */
export const compactionReabsorbLines = (
  session: string,
  extras?: readonly CompactionExtras[],
  folder?: string,
): readonly string[] =>
  compactionReabsorbTemplate(extras).map(line =>
    line
      .replaceAll(COMPACTION_FOLDER_PLACEHOLDER, folder ?? `<your Ferretry home>/${FERRET_SESSIONS_FOLDER}/${session}`)
      .replaceAll(COMPACTION_SESSION_PLACEHOLDER, session),
  );

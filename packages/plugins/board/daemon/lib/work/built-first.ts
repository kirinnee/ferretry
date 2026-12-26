/**
 * BUILT BEFORE THE TASK IS AT WORK (docs/board.md "Built before the task is at work"): a lead that writes the code by itself, with no
 * plan the owner said yes to, or with a plan and nobody to look at it. The review gate never meets such a lead: it does not move its
 * task to built, it only stops talking. So the end of its turn is read. This module is the pure half: which files a turn changed,
 * whether its task is such a case, and the words. `built-first-service.ts` decides what is said and how often.
 *
 * EVIDENCE, NOT INFERENCE. A file counts when an edit tool of the turn wrote it (and did not fail), or when a shell command of the
 * turn that writes NAMES a file git says was changed since the turn began. Only files inside the ferret's folder count, and never
 * the plan's own file.
 */
import { posix } from 'node:path';
import { formatTaskRef, type Task, tinyAndClear } from '../../../contract/index.ts';
import type { TranscriptEvent } from '../board/transcript-events.ts';
import { commandOf, EDIT_TOOLS, type Turn } from '../board/turn-check.ts';
import type { HisPress } from './his-press.ts';
import { needsRounds } from './needs-rounds.ts';
import { NO_ROUNDS_REASON, type NoRoundsWhy } from './review-gate.ts';

/** `before`: no plan was written, so no yes can stand behind the change. `work`: the plan has its yes, and no round was ever started. */
export type BuiltFirst = 'before' | 'work';

const BEFORE_WORK: ReadonlySet<string> = new Set(['triage', 'discovery', 'spec']);

/**
 * Which case the task is by itself. A plan that was sent and waits for its yes is no case: the owner has it. `work` still has to be
 * asked whether rounds were started (that is the round runner's to say).
 */
export const builtFirstOf = (task: Pick<Task, 'work' | 'dropped'>): BuiltFirst | undefined => {
  if (task.dropped !== null || task.work.kind !== 'make') return undefined;
  if (BEFORE_WORK.has(task.work.stage)) return task.work.spec === undefined ? 'before' : undefined;
  return task.work.stage === 'work' && needsRounds(task) ? 'work' : undefined;
};

/**
 * A task that STANDS STILL: sized as work that needs a plan (make or act, not tiny), with no plan written and none on its way, and a
 * ferret whose turn ended all the same. Neither `builtFirstOf` (it asks for changed files) nor any other check looks at it.
 */
export const standStillOf = (task: Pick<Task, 'work' | 'dropped'>): 'make' | 'act' | undefined => {
  const { kind, stage, spec, triage } = task.work;
  if (task.dropped !== null || (kind !== 'make' && kind !== 'act')) return undefined;
  // Discovery is the phase of a task that is still finding out, often with parts running: it has no plan on purpose.
  if (
    stage === 'discovery' ||
    // A triage that asked for discovery leaves the task at 'triage' until the move to discovery: the plan waits for what it finds out.
    (stage === 'triage' && triage?.discovery != null) ||
    !BEFORE_WORK.has(stage) ||
    spec !== undefined ||
    triage === undefined ||
    triage.size === 'tiny'
  )
    return undefined;
  return kind;
};

/** The line in the task's history that the one message to a ferret that stood still leaves: it counts them, so a restart forgets nothing. */
const STILL_NOTE = 'no plan was written: its ferret was told once to write it';
export const stillNote = (): string => STILL_NOTE;

/** Whether the task's ferret was told, and when. Only the daemon's own line counts. */
export const stillToldOf = (task: Pick<Task, 'history'>): { readonly times: number; readonly at?: string } => {
  const lines = task.history.filter(
    event => event.type === 'note' && event.actor.kind === 'daemon' && event.text.startsWith(STILL_NOTE),
  );
  const last = lines.at(-1);
  return last === undefined ? { times: 0 } : { times: lines.length, at: last.at };
};

/** The one line to a ferret whose turn ended with the plan unwritten. Its turn is the one it opens, so no file is named. */
export const standStillMessage = (task: Task, kind: 'make' | 'act'): string => {
  const file = `/tmp/plan-${task.id}.md`;
  const first =
    task.work.stage === 'spec'
      ? ''
      : `\`fy task stage ${task.id} spec --reason "the plan comes before the code"\`, then `;
  return `${formatTaskRef(task)} has no plan yet, and your turn ended without one. Write it now, in this same turn: ${first}\`fy task spec --template ${kind} > ${file}\`, fill that file in, then \`fy task spec ${task.id} --file ${file}\`. If it needs the owner's yes, the Board asks for it by itself. If you wait for something, record it with \`fy task block\` or \`fy task depend\`, so that nobody asks.`;
};

/** The words every message of this check starts with, up to what tells the two cases apart. */
const OPENING = 'You changed files, but ';
const CASE: Readonly<Record<BuiltFirst, string>> = { before: 'has no plan', work: 'is at work' };
const folded = (text: string): string => text.replace(/\s+/gu, ' ');
/**
 * Whether our own message about this case opened the turn. The words may stand anywhere in the opener: a harness records a long
 * paste inside a wrapper of its own. An opener that only points at a file is told by its send id (`ConversationLedger.pointsAt`).
 */
export const openedByUs = (turn: Pick<Turn, 'opener'>, task: Pick<Task, 'id'>, kind: BuiltFirst): boolean =>
  folded(turn.opener).includes(`${OPENING}${formatTaskRef(task)} ${CASE[kind]}`);

/** What a turn wrote: the files its edit tools named, and its shell commands that write. */
export interface TurnWrites {
  readonly files: readonly string[];
  readonly commands: readonly string[];
}

/** A redirect into a file, or a command that changes one; what only silences a stream is taken out first. */
const SILENCED = /\d?>{1,2}\s*(?:&\d|\/dev\/null)/gu;
const WRITES =
  /(?:>|\b(?:tee|mv|cp|rm|patch|truncate|install)\b|\b(?:sed|perl)\b[^|;&]*\s-\w*i|\bgit\s+(?:apply|mv|rm)\b)/u;
const PATCHED = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/gmu;

const unquoted = (word: string): string => word.replace(/^(["'])(.*)\1$/su, '$2');
/** The plan's own file in a `fy task spec` command: what it reads, and what the template was written to. */
const PLAN_FILES = /(?:--file[= ]\s*|>{1,2}\s*)("[^"]+"|'[^']+'|[^\s;|&]+)/gu;

const textOf = (input: unknown): string => {
  if (typeof input === 'string') return input;
  if (typeof input !== 'object' || input === null) return '';
  const { input: patch, patch: other } = input as { readonly input?: unknown; readonly patch?: unknown };
  return typeof patch === 'string' ? patch : typeof other === 'string' ? other : '';
};
const pathOf = (input: unknown): string | undefined => {
  if (typeof input !== 'object' || input === null) return undefined;
  const { file_path: file, notebook_path: notebook } = input as {
    readonly file_path?: unknown;
    readonly notebook_path?: unknown;
  };
  return typeof file === 'string' ? file : typeof notebook === 'string' ? notebook : undefined;
};
const patchedIn = (text: string): readonly string[] =>
  [...text.matchAll(PATCHED)].map(found => (found[1] ?? '').trim());

/** `path` as it lies in `folder`, or `undefined` when it lies outside. */
const inside = (folder: string, path: string): string | undefined => {
  const within = posix.relative(folder, posix.resolve(folder, path));
  return within === '' || within === '..' || within.startsWith('../') ? undefined : within;
};

/** What the turn wrote inside `folder`, the plan's own file left out. A tool call that failed wrote nothing. */
export const turnWrites = (turn: Turn, folder: string): TurnWrites => {
  const failed = new Set(
    turn.events.flatMap(event => (event.kind === 'tool-result' && event.result.isError ? [event.result.callId] : [])),
  );
  const calls = turn.events.flatMap((event: TranscriptEvent) =>
    event.kind === 'tool-call' && !failed.has(event.call.id) ? [event.call] : [],
  );
  const commands = calls.flatMap(call => commandOf(call.input) ?? []);
  const plan = new Set(
    commands
      .filter(command => /\btask\s+spec\b/u.test(command))
      .flatMap(command => [...command.matchAll(PLAN_FILES)].map(found => inside(folder, unquoted(found[1] ?? '')))),
  );
  const named = calls.flatMap(call => {
    if (!EDIT_TOOLS.has(call.name)) return patchedIn(commandOf(call.input) ?? '');
    const path = pathOf(call.input);
    return path === undefined ? patchedIn(textOf(call.input)) : [path];
  });
  const files = named.flatMap(path => inside(folder, path) ?? []).filter(path => !plan.has(path));
  return {
    files: [...new Set(files)],
    commands: commands.filter(
      command => !/\btask\s+spec\b/u.test(command) && WRITES.test(command.replace(SILENCED, '')),
    ),
  };
};

/** Of the files git says were changed, those a writing command of the turn names. */
export const namedByCommands = (changed: readonly string[], commands: readonly string[]): readonly string[] =>
  changed.filter(path => commands.some(command => command.includes(posix.basename(path))));

/** What the words need: whether a review can run here, and the start of the rounds with everything that is known filled in. */
export interface CaseFacts {
  /** Why no review can run for the task here; `undefined` when one can, or nobody can say. */
  readonly noRounds?: NoRoundsWhy | 'off';
  readonly roundStart: string;
  /** Decided no loop: after his yes the lead builds it, runs its checks and says built; no rounds are started. */
  readonly noLoop?: true;
  /** The ferret stopped, so it could not be sent back: the owner is asked at once. */
  readonly stopped?: true;
  /** The task stood still: no file was changed, the plan was asked for once and is still not there. */
  readonly still?: true;
  /** His "Build it" on an item, when it is the yes to a small plan of exactly that. */
  readonly press?: Pick<HisPress, 'item' | 'words'>;
}

/** Why no review runs here, in a few words. */
const noRoundsWords = (why: NoRoundsWhy | 'off'): string =>
  why === 'off' ? 'rounds are switched off' : NO_ROUNDS_REASON[why];

/** Which runtime has quota left is not known here, and `fy recommend` says it. */
const OTHER_REVIEWER = '(or another reviewer from `fy recommend`).';

const step = (index: number, words: string): string => `${String(index + 1)}. ${words}`;

/**
 * The steps from a change nobody planned to its yes: every command filled in, one step a line, for a small model too. A command names
 * the task by its id alone: in a shell a bare `&F7` ends the command before it.
 */
const planSteps = (task: Task, facts: CaseFacts): string => {
  const file = `/tmp/plan-${task.id}.md`;
  const { press } = facts;
  // With his press behind it the plan may be approved at once; the answer of `fy task spec` says which.
  const wait =
    press === undefined
      ? "Wait for the owner's yes."
      : "If the answer says approved, go on at once; else wait for the owner's yes.";
  const marks =
    press === undefined
      ? ''
      : ` He said "${press.words}" on ^${press.item}: a small plan of what that item showed him needs no second yes. So end each line under Decisions with its mark: (owner) for what stood on the item, (new) for a detail you settled yourself. He is told of it, not asked, unless it is about money, sign-in, stored data, going live or hard to undo. What his wish did not ask for is no (new): leave it out and tell him.`;
  return [
    ...(task.work.triage === undefined
      ? [
          `\`fy task triage ${task.id} --kind make --size small --risk low${facts.noRounds === 'off' ? '' : ' --loop yes|no --loop-why "<one line>"'} --title "<2 to 5 words that name the wish>"\` (say the true size and risk: tiny, small, medium or large; low, medium or high; the sign-in, money, deleting and going live are never tiny or low${facts.noRounds === 'off' ? '' : '; and whether a mistake here hurts: loop yes, else no'}). When the answer says it is at work (tiny), skip ALL steps below: finish it, check it yourself, then tell the owner the result.`,
        ]
      : []),
    ...(task.work.stage === 'spec'
      ? []
      : [`\`fy task stage ${task.id} spec --reason "the plan comes before the code"\``]),
    `\`fy task spec --template ${task.work.kind ?? 'make'} > ${file}\`, then fill that file in${facts.still === true ? '' : ': what you built already, and what is still missing'}.${marks}`,
    `\`fy task spec ${task.id} --file ${file}\` (the owner is asked by itself; ask nothing about it yourself).`,
    task.work.kind === 'act'
      ? `${wait} Then do it, and run \`fy task stage ${task.id} done --reason "…"\`.`
      : facts.noLoop === true || facts.noRounds === 'off'
        ? `${wait} Then build it, run its checks, and run \`fy task stage ${task.id} built --reason "…"\`.${facts.noLoop === true ? ' No rounds: it was decided no loop.' : ''}`
        : facts.noRounds === undefined
          ? `${wait} Then start its rounds: \`${facts.roundStart}\` ${OTHER_REVIEWER}`
          : `${wait} No review can run here (${noRoundsWords(facts.noRounds)}), so after the yes you finish it yourself and run \`fy task stage ${task.id} built --reason "…"\`.`,
  ]
    .map((words, index) => step(index, words))
    .join('\n');
};

const roundSteps = (facts: CaseFacts): string =>
  [
    `\`${facts.roundStart}\` ${OTHER_REVIEWER}`,
    'Is your change committed already? Then first take back your own commits of this task (git revert, by name; never a reset): the rounds build it from the plan and move the task to built when they pass.',
  ]
    .map((words, index) => step(index, words))
    .join('\n');

/** The steps the case asks for, for the message and for the owner's "Have it reviewed". */
export const builtFirstSteps = (kind: BuiltFirst, task: Task, facts: CaseFacts): string =>
  kind === 'before' ? planSteps(task, facts) : roundSteps(facts);

/** The message that sends a lead back. It starts with {@link OPENING}, the task and its case, so the turn it opens is known. */
export const builtFirstMessage = (kind: BuiltFirst, task: Task, facts: CaseFacts): string => {
  const ref = formatTaskRef(task);
  if (kind === 'work' && facts.noRounds !== undefined)
    return `${OPENING}${ref} ${CASE.work} and nobody else looks at it: no review can run here (${noRoundsWords(facts.noRounds)}). When it is finished and committed, run \`fy task stage ${task.id} built --reason "…"\`: ${tinyAndClear(task.work.triage) ? `it goes straight on, with no review and no question for the owner. Tell the owner the result, as a tiny task always does; if he asked for a loop and none could run, say so there: "You asked for a loop. None could run: <why>."` : 'the owner is then asked by itself to accept it without a review: ask nothing about it yourself.'}`;
  const why =
    kind === 'before'
      ? `${CASE.before} the owner said yes to${facts.noRounds === 'off' ? '' : ', and nobody has reviewed it'}`
      : `${CASE.work} and its rounds were never started, so nobody has reviewed it`;
  const go =
    kind === 'before'
      ? `\nOnly if the owner himself told you to build it without a plan: \`fy task stage ${task.id} work --reason 'the owner said: "<his exact words>"'\` instead of the plan. The words are looked up in his messages.`
      : '';
  return `${OPENING}${ref} ${why}. Do not build on. Keep what you wrote.\n${builtFirstSteps(kind, task, facts)}${go}`;
};

/** How often one task is told about one case before the owner is asked. */
export const MAX_TOLD = 2;
const TOLD: Readonly<Record<BuiltFirst, string>> = {
  before: 'files were changed before a plan had a yes',
  work: 'files were changed at work with no rounds started',
};
/** The line in the task's history that a message leaves: what counts them, so a restart forgets nothing. */
export const toldNote = (kind: BuiltFirst, time: number): string =>
  `${TOLD[kind]}: its ferret was sent back (${String(time)} of ${String(MAX_TOLD)})`;

/** How often the task was told about the case, and when last. Only the daemon's own lines count. */
export const toldOf = (
  task: Pick<Task, 'history'>,
  kind: BuiltFirst,
): { readonly times: number; readonly at?: string } => {
  const lines = task.history.filter(
    event => event.type === 'note' && event.actor.kind === 'daemon' && event.text.startsWith(`${TOLD[kind]}: `),
  );
  const last = lines.at(-1);
  return last === undefined ? { times: 0 } : { times: lines.length, at: last.at };
};

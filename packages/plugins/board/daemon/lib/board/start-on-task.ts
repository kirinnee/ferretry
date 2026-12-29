/**
 * START A FERRET ON A TASK, as the owner asks for it from a notice or a task (`docs/board.md`, "Start a ferret on
 * a task").
 *
 * The button starts a NEW ferret, never the task's old one: the owner asked for somebody on the task, and the old
 * ferret may be gone, may have been started for another repository, or may carry a focus the task has since left.
 * Everything the new ferret needs is decided here, from the task, and none of it comes from the client:
 *
 * - **the task** is its focus task and its anchor, and is assigned to it (`FerretCards.open`, the same write
 *   `fy new --task` makes) — the start itself moves the task into its working lane;
 * - **the folder** is the task's own project's folder, resolved from the task as it is NOW, so a task refiled to
 *   another project starts in that project's folder;
 * - **the runtime** is the machine's default (a start that names none);
 * - **the brief** is the task: its ask, summary, premise and context, how to test it, its links and last events.
 *
 * Idempotent and alone per task: the check and the start run as one {@link StartOnCardPorts.exclusive} step, so a
 * retry after a lost response, or a second client, finds the first start's ferret and gets it back instead of
 * starting another. A task a live ferret already holds is never started a second time. A click's own key
 * ({@link StartOnCardPorts.recall}) also answers a retry once that ferret has finished, when no liveness is left to
 * find it by; a new click carries a new key and may start new work.
 *
 * Pure: the task, the lock, the roster and the start arrive through the ports; authority is the caller's.
 */
import {
  type TaskId,
  type TaskResponse,
  type TaskStartResponse,
  type TaskStartState,
  type TaskView,
  describeTaskEvent,
  workLaneName,
  workLaneCategory,
  formatTaskRef,
  isPlanOwed,
  type PrLink,
  type RepoLine,
  writtenProgressParts,
} from '../../../contract/index.ts';
import type { BoardCaller } from './authority.ts';
import { mergeTargetBrief, type StackedOn } from '../work/stack.ts';
import { BoardError } from './errors.ts';
import { prHistory } from '../../../contract/pr-selection.ts';

/** The most a session's title holds: `FerretTitleSchema` counts `.length` (UTF-16 units), not signs. */
const TITLE_UNITS = 120;

/**
 * The task's title as a session title: cut after whole characters (graphemes) until it is at most {@link TITLE_UNITS} units long
 * (never through the middle of an emoji), then trimmed. `undefined` when nothing is left: the session then has no title.
 */
export function sessionTitleOf(title: string): string | undefined {
  let kept = '';
  // Whole visible characters (a family emoji or a flag is several signs joined, and stays whole or goes whole).
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(title)) {
    if (kept.length + segment.length > TITLE_UNITS) break;
    kept += segment;
  }
  const trimmed = kept.trim();
  return trimmed === '' ? undefined : trimmed;
}

/**
 * What the board asks Ferrets for when he starts a ferret on a task: no `name` (the ferret gets a free callsign like any other
 * start; a title is never a callsign), and the task's title as the session's TITLE when one is left after the cut.
 */
export function ferretStartOf(input: {
  readonly folder: string;
  readonly prompt: string;
  readonly title: string;
  /** The task it is started on, named to Ferrets so that the launch knows it. */
  readonly task: TaskId;
}) {
  const title = sessionTitleOf(input.title);
  return {
    folder: input.folder,
    prompt: input.prompt,
    by: 'board' as const,
    options: { card: input.task, ...(title === undefined ? {} : { title }) },
  };
}

/** What a new ferret on a task is started with: all of it the daemon's decision, none of it the client's. */
export interface NewFerretOnTask {
  readonly card: TaskView;
  /** The task's project's folder. */
  readonly folder: string;
  /** The session's TITLE: the task's title, free-form. The ferret gets a free callsign of its own; a title is never a callsign. */
  readonly title: string;
  /** The brief built from the task. */
  readonly prompt: string;
}

export interface StartOnTaskPorts {
  card(id: TaskId): Promise<TaskResponse>;
  /**
   * Where the task's change merges: the repos its spec names with the branch each merges into (`Repos`), and each task it is
   * stacked on with where its PR goes once that one merged. Absent, or an unreadable section, tells the ferret nothing.
   */
  mergeTargetOf?(id: TaskId): Promise<{ readonly repos: readonly RepoLine[]; readonly stacked: readonly StackedOn[] }>;
  /** Why the task stays in Triage, or at its spec with no plan, once a ferret holds it (the one sentence of the Work rules), else `undefined`. */
  heldIn?(id: TaskId): Promise<string | undefined>;
  /** The folder the task's project is registered at; `undefined` for a project with none (Unfiled). */
  folderOf(task: TaskView): Promise<string | undefined>;
  /** Every ferret that is alive on this machine, with the task it is working on (`null`: none). */
  live(): Promise<ReadonlyMap<string, TaskId | null>>;
  /** Every ferret whose pane could not be stopped (`kill_failed`): terminal, yet possibly still running, with its task. */
  stuck(): Promise<ReadonlyMap<string, TaskId | null>>;
  /** Runs `work` alone for this task: a second start of the same task waits for the first to finish. */
  exclusive<T>(id: TaskId, work: () => Promise<T>): Promise<T>;
  /** Starts the new ferret, with the task assigned to it. Throws {@link TaskStartRefused}. */
  start(start: NewFerretOnTask): Promise<StartedFerret>;
  /** What an earlier start with this key came to, kept apart from liveness; `undefined` for a key never seen. */
  recall(key: string): TaskStartResponse | undefined;
  /** Keeps what a start came to, under the key its click carried. */
  remember(key: string, result: TaskStartResponse): void;
  /**
   * One word to the lead that a task with no plan yet, or one it has not handed out, was started past it, so that two do not do the same work. Never rejects: the
   * ferret runs by then.
   */
  tellLead?(lead: string, ferret: string, task: TaskView): Promise<void>;
  /** Stops a ferret whose task was taken from it by a close that raced the start. */
  stop(ferret: string, reason: string): Promise<void>;
  /** The shipped command name, so every command the brief prints exists after a rename. */
  readonly bin: string;
}

/** The ferret a start made: the launch can fail after the session exists, and then `status` is `failed` with its `reason`. */
interface StartedFerret {
  readonly ferret: string;
  readonly status: 'started' | 'failed';
  readonly reason?: string | undefined;
}

/** Why the new ferret would not start: the words are the start's own, for the person to read. */
export class TaskStartRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CardStartRefused';
  }
}

/** What the owner's start came to; `started: false` means a live ferret already holds the task and nothing was started. */
export type TaskStarted = TaskStartResponse;

const GONE = 'This task is finished: a finished task is not started again.';

/** Whether the task was closed or dropped: nothing is started on it. */
function closed(task: TaskView): boolean {
  return task.dropped !== null || workLaneCategory(task.laneId) === 'closed';
}

const section = (heading: string, text: string): readonly string[] =>
  text.trim() === '' ? [] : ['', `${heading}:`, text.trim()];

/** The task stands at Triage or at its spec, and no word of a plan is written. */
const hasNoPlan = ({ work }: TaskView): boolean =>
  work.spec === undefined && (work.stage === 'triage' || work.stage === 'spec');

/** …and no ferret was ever put on it. */
const isNotBegun = (task: TaskView): boolean => task.assignee === null && hasNoPlan(task);

/**
 * The live ferret that holds the task: its assignee; else its owner, unless the task is unclaimed in the backlog
 * (nobody's work yet, so a lead being alive does not hold every task it has not handed out); else any live ferret
 * whose focus it is. NOBODY holds a task with no plan that no live ferret is assigned to (one that never launched, or ended
 * before a word of a plan, is on nothing): every write of a ferret puts the task into its focus, a triage and a note too, so the focus
 * says there only who looked at it last.
 */
export function heldBy(task: TaskView, live: ReadonlyMap<string, TaskId | null>): string | undefined {
  if (hasNoPlan(task) && (task.assignee === null || !live.has(task.assignee))) return undefined;
  if (task.assignee !== null) {
    if (live.has(task.assignee)) return task.assignee;
  } else if (live.has(task.owner)) {
    if (workLaneCategory(task.laneId) !== 'backlog') return task.owner;
  }
  return [...live].find(([, focus]) => focus === task.id)?.[0];
}

/** The task as the block a continuing ferret reads: what it is, the owner's words, its links and its newest history. */
const FOCUS_HISTORY_LINES = 5;

const prLine = (pr: PrLink): string => `PR #${String(pr.number)} ${pr.url} (${pr.draft ? 'draft' : pr.state})`;

const focusTaskBrief = (task: TaskView): string => {
  const lines = [
    `Your task: ${formatTaskRef(task)} — ${task.title}`,
    `Lane: ${workLaneName(task.laneId)}`,
    '',
    `The ask, verbatim (${task.ask.source}):`,
    task.ask.text,
  ];
  for (const clarification of task.clarifications)
    lines.push('', `Clarified, verbatim (${clarification.source}):`, clarification.text);
  const links = [
    ...prHistory(task).map(prLine),
    ...(task.links.branch === null ? [] : [`branch ${task.links.branch}`]),
    ...task.links.commits.map(commit => `commit ${commit}`),
    ...task.links.docs.map(doc => `doc ${doc}`),
  ];
  if (links.length > 0) lines.push('', 'Links:', ...links.map(link => `- ${link}`));
  lines.push(
    '',
    'Last on the task:',
    ...task.history
      .slice(-FOCUS_HISTORY_LINES)
      .map(event => `- ${event.at}  ${describeTaskEvent(event, workLaneName, id => id)}`),
  );
  return lines.join('\n');
};

/** Where the work stands for the one that takes it over: begun by a ferret that is gone, or by nobody, and then who sorted it. */
const leftBy = (task: TaskView): string => {
  if (!isNotBegun(task))
    return 'Its last ferret has finished, so nobody else is working on it. Read what is already done, then carry on from there.';
  const sorted = task.history.findLast(event => event.type === 'triaged')?.actor;
  const by = sorted?.kind === 'ferret' ? `; ${sorted.name} only triaged it` : '';
  return `Nobody has begun it yet${by}. Read what is there, then begin.`;
};

/** What the living lead of a task that was not begun, or not handed out, hears when the owner started a ferret on it. */
export const startedPast = (task: Pick<TaskView, 'id'>, name: string): string =>
  `The owner started ${name} on ${formatTaskRef(task)}. That ferret has it now: leave its plan and its work to it.`;

/** The first turn of the new ferret: who asked, the task's own words, then the task as a continuing ferret reads it. */
export function startOnTaskBrief(
  task: TaskView,
  bin: string,
  target: { readonly repos: readonly RepoLine[]; readonly stacked: readonly StackedOn[] } = { repos: [], stacked: [] },
  held?: string,
): string {
  const ref = formatTaskRef(task);
  return [
    `The owner asked you to take over task ${ref}. ${leftBy(task)}`,
    ...section('Summary', task.summary),
    ...section(
      'Progress',
      writtenProgressParts(task.progress)
        .map(part => `${part.label}:\n${part.text.trim()}`)
        .join('\n\n'),
    ),
    ...section('Why it exists', task.premise),
    ...section('Context', task.context),
    ...section('How to test', task.howToTest),
    '',
    focusTaskBrief(task),
    ...mergeTargetBrief(target.repos, target.stacked),
    '',
    held !== undefined
      ? `The daemon assigned ${ref} to you; it ${isPlanOwed(task) ? 'stands at its spec, its plan is not written' : 'stays in Triage'} and nothing moves it yet. ${held} \`${bin} task note\` adds progress.`
      : `The daemon assigned ${ref} to you and moved it into its working lane; \`${bin} task note\` adds progress.`,
  ].join('\n');
}

const noFolder = (ref: string): string =>
  `${ref} is not filed under a project folder on this machine yet, so there is nowhere to start a ferret on it. A new task is often filed by itself in a moment; if this one is not, file it under a project.`;

/** What {@link startStateOf} asks: the reads the start itself decides with, and nothing that writes. */
export interface StartStatePorts extends Pick<StartOnTaskPorts, 'card' | 'live' | 'folderOf'> {
  nameOf(ferret: string): Promise<string>;
  /** Whether the task's spec or design waits for the owner's yes, and what that yes starts: a new ferret (nobody leads the task), or its stopped lead again. */
  waitsForYes(id: TaskId): Promise<'no' | 'waits' | 'starts' | { readonly wakes: string }>;
  /** Why the task cannot be handed to a ferret now (it waits on another task, its board is archived); `undefined` when it can. */
  refusal(id: TaskId): Promise<string | undefined>;
  /** The name of the runtime a start that names none takes; `undefined` when the machine has no default, or nobody can say. */
  startsOn(): Promise<string | undefined>;
}

/** What the owner's start would meet now, for ONE task: it reads every live ferret, so it is never asked for a row of a list. */
export async function startStateOf(ports: StartStatePorts, id: TaskId): Promise<TaskStartState> {
  const { card: task } = await ports.card(id);
  if (closed(task)) return { state: 'over' };
  const ferret = heldBy(task, await ports.live());
  if (ferret !== undefined) return { state: 'held', ferret, name: await ports.nameOf(ferret) };
  const yes = await ports.waitsForYes(id);
  if (yes !== 'no') {
    if (typeof yes === 'object') return { state: 'yes', wakes: await ports.nameOf(yes.wakes) };
    const starts = yes === 'starts' ? await ports.startsOn() : undefined;
    return { state: 'yes', ...(starts === undefined ? {} : { starts }) };
  }
  const why = await ports.refusal(id);
  if (why !== undefined) return { state: 'waits', why };
  const folder = await ports.folderOf(task);
  if (folder === undefined) return { state: 'waits', why: noFolder(formatTaskRef(task)) };
  const runtime = await ports.startsOn();
  return { state: 'free', folder, ...(runtime === undefined ? {} : { runtime }) };
}

/**
 * Why the owner's OTHER start, a new ferret of his own choice that names the task (New ferret, `fy start --task`), takes it from nobody:
 * a live ferret has it, or its plan waits for his yes. The rule is {@link startStateOf}'s, so what a page says and what a start does are one;
 * `undefined` when it may go on. `own` is the ferret that start made, once it exists: it never stands in its own way.
 */
export async function takenBefore(
  ports: Pick<StartStatePorts, 'card' | 'live' | 'nameOf' | 'waitsForYes'>,
  id: TaskId,
  own?: string,
): Promise<string | undefined> {
  const { card: task } = await ports.card(id);
  const ref = formatTaskRef(task);
  const holder = heldBy(task, new Map([...(await ports.live())].filter(([ferret]) => ferret !== own)));
  if (holder !== undefined)
    return `${await ports.nameOf(holder)} has ${ref}, and a second ferret on it would do the same work: write to that one, or stop it first.`;
  return (await ports.waitsForYes(id)) !== 'no' ? `${ref} waits for your yes: read its plan first.` : undefined;
}

export async function startOnTask(
  ports: StartOnTaskPorts,
  id: TaskId,
  caller: BoardCaller,
  key?: string,
): Promise<TaskStarted> {
  if (caller.kind !== 'owner') {
    throw new BoardError('forbidden', 'only the owner may start a ferret on a task from here', ['owner-human']);
  }
  const kept = key === undefined ? undefined : `${id}:${key}`;
  return await ports.exclusive(id, async () => {
    const remembered = kept === undefined ? undefined : ports.recall(kept);
    if (remembered !== undefined) return remembered;
    const { card: task } = await ports.card(id);
    const ref = formatTaskRef(task);
    if (closed(task)) throw new BoardError('invalid', GONE);
    const live = await ports.live();
    const holder = heldBy(task, live);
    if (holder !== undefined) {
      const held = { card: task.id, ferret: holder, started: false };
      if (kept !== undefined) ports.remember(kept, held);
      return held;
    }
    // A pane that would not stop is terminal to the roster but may still be working: it holds the task, so a start
    // beside it is refused until the owner has stopped it.
    const stuck = [...(await ports.stuck())].some(([ferret, focus]) => task.assignee === ferret || focus === task.id);
    if (stuck) throw new BoardError('invalid', `A ferret on ${ref} could not be stopped; stop it first.`);
    const folder = await ports.folderOf(task);
    if (folder === undefined) {
      throw new BoardError('invalid', noFolder(ref));
    }
    let launched: StartedFerret;
    try {
      launched = await ports.start({
        card: task,
        folder,
        title: task.title,
        prompt: startOnTaskBrief(task, ports.bin, await ports.mergeTargetOf?.(id), await ports.heldIn?.(id)),
      });
    } catch (error) {
      if (error instanceof TaskStartRefused)
        throw new BoardError('invalid', `No ferret was started on ${ref}: ${error.message}`);
      throw error;
    }
    const { ferret } = launched;
    // The launch failed once the session existed: say why, and start nothing. A failed record is not proof that
    // nothing runs (the lifecycle can fail AFTER it typed the first turn, and leaves the pane up), and a failed
    // session is not live, so a retry would start a second ferret beside it: the pane is stopped first, and only a
    // stopped one lets the start be called failed. The task stays as the start left it, assigned to a ferret that
    // is not running, so the Warden names it again.
    if (launched.status === 'failed') {
      const why = launched.reason ?? 'it did not launch';
      try {
        await ports.stop(ferret, `${ref}: the ferret failed to launch`);
      } catch (error) {
        const stuck = error instanceof Error ? error.message : String(error);
        throw new BoardError(
          'invalid',
          `No ferret was started on ${ref}: ${why}. It could not be stopped (${stuck}), so check it before starting another.`,
        );
      }
      throw new BoardError('invalid', `No ferret was started on ${ref}: ${why}`);
    }
    // A close that raced the start wins, wherever in the start it landed: before the assignment it refuses the task,
    // after it the drop or the move to a closed lane leaves the assignee in place, so the task is read again whole.
    const after = await ports.card(id);
    if (after.card.assignee !== ferret || closed(after.card)) {
      await ports.stop(ferret, `${ref} was closed while the ferret started on it`);
      throw new BoardError('invalid', GONE);
    }
    const result = { card: task.id, ferret, started: true };
    if (kept !== undefined) ports.remember(kept, result);
    // A lead that has not handed the task out may be about to go on with it itself (its plan was approved a moment ago).
    if ((hasNoPlan(task) || task.assignee === null) && live.has(task.owner))
      await ports.tellLead?.(task.owner, ferret, task);
    return result;
  });
}

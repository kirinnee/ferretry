/**
 * ORPHANED TASKS: the Warden's one anomaly about a TASK rather than a ferret (`board-design.md` §3.3, §3.4).
 *
 * ═══ WHAT ORPHANED MEANS ═══
 *
 * A task in an active or review lane whose ferret is finished (or gone from this machine), with no live
 * ferret anywhere under it. The board derives that (`board/activity.ts`, `activity: 'orphaned'`) and this
 * module never decides it again: it reads the board's word, so the task drawn red on the board and the
 * task the Warden reports are always the same tasks.
 *
 * ═══ WHO IS TOLD ═══
 *
 * Nothing is investigated: the fault is categorical, and its remedy is somebody picking the task up. So:
 *
 * 1. the task's LEAD gets a queued message through the ordinary send path: resume the ferret, hand the task on, or
 *    drop it. The lead is the task's OWNER ferret when it is alive and is not the finished ferret itself; when the
 *    owner ferret is gone too, its own lead (`lead.ts`), and that lead's lead when that one is gone as well;
 * 2. otherwise nobody above the task can be told (its line ends at the person), so the owner reads it on the ONE
 *    machine item that lists every such task (`orphan-item.ts`, v4's single list), SILENTLY: the design says only
 *    owner-only things buzz the phone. A task joins it when no live lead can be told, and leaves it when a ferret is on
 *    the task again. Never one ask per task: a board holds 20 unresolved items.
 *
 * Once to each lead in one EPISODE: one task left by one ferret. The Warden remembers whom it told
 * ({@link OrphanMemory}) and names it to the board, which calls the task orphaned no more while that lead lives, has its ten minutes
 * (`lead.ts`) and nothing changes. After them the next one above it hears it, and with none left the task moves on to the list. A
 * ferret that says it has the task keeps it as long as that holds; then the next one above THAT ferret hears it. A task that is no longer orphaned is
 * forgotten and drops off the list: when it is orphaned again it is news again.
 *
 * Pure: the board, the fleet and the memory arrive through the arguments.
 */
import {
  type Asleep,
  awakeMs,
  type LeadTold,
  type StandsWhy,
  type TaskId,
  type TaskView,
  formatTaskRef,
  workLaneName,
} from '@ferretry/plugin-board/contract';
import { MACHINE_AGENDA_ID } from '@ferretry/core-asks/contract/v2';
import { AGENDA_PUSH_BODY_LENGTH, clipAtWord } from './protocol.ts';
import { inWardenLineage, type WardenAnomaly } from './detect.ts';
import { leadOf, leadTime } from './lead.ts';
import { wardenTeammateToken } from './prompt.ts';
import { NO_ANSWER, takeSince } from './stuck-take.ts';
import { instantMs, isoFromMs } from './time.ts';
import { isTerminalStatus, type WardenSessionView } from './types.ts';

/** Every task as the board derives it: one read per sweep. */
export interface WardenBoardRead {
  readonly views: readonly TaskView[];
  /** Why each task that stands for a reason stands, as the board says it. Absent: it says none. */
  readonly stands?: ReadonlyMap<string, StandsWhy>;
}

/** The task's working ferret: the assignee, else the owner (Board's rule: a `null` assignee reads as the owner). */
const effectiveAssignee = (task: Pick<TaskView, 'owner' | 'assignee'>): string => task.assignee ?? task.owner;

/** The anomaly identity of an orphaned task: about the task, so two tasks one ferret left are two flags. */
export const orphanFleetKey = (id: TaskId): string => `card:${id}`;

/**
 * The source reference of the per-card ask an earlier Warden raised on a ferret's board (`warden-orphan:<task>`): only
 * read now, to close what such a board still holds ({@link OrphanPlan.resolve}).
 */
const orphanTaskAskRef = (id: TaskId): string => `warden-orphan:${id}`;

const laneName = (view: TaskView): string => workLaneName(view.laneId);

/** A ferret as a reference a reader's client can prove and link: its callsign, else its bare id. */
const ferretRef = (sessionId: string, fleet: ReadonlyMap<string, WardenSessionView>): string => {
  const teammate = fleet.get(sessionId)?.config.teammate;
  return teammate === undefined ? sessionId : wardenTeammateToken(teammate);
};

/** What became of a task's ferret, in words: its terminal status, or that it is gone. */
const endedAs = (sessionId: string, fleet: ReadonlyMap<string, WardenSessionView>): string => {
  const session = fleet.get(sessionId);
  return session === undefined ? 'no longer on this machine' : session.state.status;
};

// ── Detection ────────────────────────────────────────────────────────────────────────────────────────

/**
 * One `orphaned_card` anomaly per task the board calls orphaned. A task a warden (or anything a warden
 * spawned) was left holding is not flagged: the Warden never reports its own lineage.
 */
export function detectOrphanedTasks(
  board: WardenBoardRead,
  sessions: readonly WardenSessionView[],
  nowMs: number,
): readonly WardenAnomaly[] {
  const fleet = new Map(sessions.map(session => [session.config.id, session]));
  const anomalies: WardenAnomaly[] = [];
  for (const view of board.views) {
    if (view.activity !== 'orphaned') continue;
    const assignee = effectiveAssignee(view);
    const session = fleet.get(assignee);
    if (session !== undefined && inWardenLineage(session, fleet)) continue;
    const since = view.lastTouchedAt ?? view.createdAt;
    const sinceMs = instantMs(since);
    const idleMinutes = sinceMs === undefined || nowMs < sinceMs ? undefined : Math.floor((nowMs - sinceMs) / 60_000);
    anomalies.push({
      kind: 'orphaned_card',
      sessionId: assignee,
      fleetKey: orphanFleetKey(view.id),
      task: { id: view.id },
      ...(session?.config.teammate === undefined ? {} : { teammate: session.config.teammate }),
      ...(session?.config.label === undefined ? {} : { label: session.config.label }),
      // A ferret gone from this machine has no status left to report; `stopped` is the honest nearest.
      status: session?.state.status ?? 'stopped',
      detail: `${formatTaskRef(view)} “${view.title}” is in ${laneName(view)}, but its ferret ${ferretRef(assignee, fleet)} is ${endedAs(assignee, fleet)} and nothing under it is alive`,
      since,
      ...(idleMinutes === undefined ? {} : { idleMinutes }),
      subject: `${orphanFleetKey(view.id)}|assignee:${assignee}`,
    });
  }
  return anomalies;
}

// ── Escalation ───────────────────────────────────────────────────────────────────────────────────────

/**
 * Whom the Warden told about one orphaned task, this episode:
 *
 * - `owner`: a message to the owner ferret `to`;
 * - `list`: the task is a row of the ONE machine item (`to` is that board);
 * - `notice`: a per-card ask on the board of ferret `to`, as an earlier Warden raised. Never made now: the next sweep
 *   closes it ({@link OrphanPlan.resolve}) and forgets it.
 */
export interface OrphanTold {
  /** The finished ferret the task was left by: the episode. */
  readonly assignee: string;
  readonly via: 'owner' | 'list' | 'notice';
  /** The owner ferret messaged, the machine board, or the session whose board holds a per-card ask. */
  readonly to: string;
  readonly at: string;
  /** The end of the first turn of that lead since, once it was seen (`lead.ts`). */
  readonly turned?: string;
}

/** A task remembered as a row of the machine item, from `at`. */
export const orphanListed = (assignee: string, at: string): OrphanTold => ({
  assignee,
  via: 'list',
  to: MACHINE_AGENDA_ID,
  at,
});

/** Every orphaned task the Warden has told somebody about, keyed by task id. */
export type OrphanMemory = Readonly<Record<string, OrphanTold>>;

/** A lead that was told has its time no longer than this by the plain clock. */
const TOLD_HOLDS_MS = 24 * 60 * 60_000;

/**
 * Whether the lead that was told lives and still has its time, and the end of its first turn since. Time asleep does not count, for a day
 * at most: it is read from the looks for stuck work, and when those fail all time would read as asleep, and the next lead would never hear.
 */
const timeOf = (
  told: OrphanTold,
  lead: WardenSessionView | undefined,
  nowMs: number,
  asleep: readonly Asleep[] = [],
) => {
  const word = { at: instantMs(told.at) ?? 0, turned: instantMs(told.turned) };
  const { turned, has } = leadTime(lead, word, fromMs => awakeMs(fromMs, nowMs, asleep));
  const holds = has && nowMs - word.at < TOLD_HOLDS_MS;
  return { turned, has: holds && lead !== undefined && !isTerminalStatus(lead.state.status) };
};

/** The leads that were told, as the board is told of them: while one lives and has its time, its task stands for that reason. */
export const leadsToldOf = (
  memory: OrphanMemory,
  fleet: readonly WardenSessionView[],
  nowMs: number,
  asleep?: readonly Asleep[],
): readonly LeadTold[] => {
  const byId = new Map(fleet.map(each => [each.config.id, each]));
  return Object.entries(memory).flatMap(([task, told]) =>
    told.via === 'owner'
      ? [
          {
            task,
            to: told.to,
            at: told.at,
            ...(timeOf(told, byId.get(told.to), nowMs, asleep).has ? { hasTime: true as const } : {}),
          },
        ]
      : [],
  );
};

/** One task as a row of the machine item: its id, the ferret that left it, the one line that names it, and since when it has waited. */
export interface OrphanedTask {
  readonly id: TaskId;
  /** The finished ferret the task was left by: the episode. */
  readonly assignee: string;
  readonly line: string;
  readonly waitingSince: string;
}

/** A message to the owner ferret, and the row the task becomes when the message cannot be typed. */
interface OrphanMessage {
  readonly taskId: TaskId;
  readonly assignee: string;
  readonly sessionId: string;
  readonly message: string;
  /**
   * The row to list instead when the message cannot be typed. A message that did not land was not remembered, so every
   * sweep typed it again: nine messages every two minutes, each refused by the same composer, crowding out the owner's
   * own message to that ferret.
   */
  readonly fallback: OrphanedTask;
}

/** A per-card ask an earlier Warden raised, to close: its task is no longer orphaned, or is listed now. */
export interface OrphanResolution {
  readonly taskId: TaskId;
  readonly sessionId: string;
  readonly sourceRef: string;
  readonly note: string;
}

export interface OrphanPlan {
  /** The messages to type to live owner ferrets. */
  readonly tell: readonly OrphanMessage[];
  /** The tasks listed on the machine item without any message: no live owner ferret can be told. */
  readonly list: readonly OrphanedTask[];
  /** The per-card asks still on ferret boards from before the list: each is closed, once. */
  readonly resolve: readonly OrphanResolution[];
  /** The memory to keep, before any message is recorded as landed. */
  readonly memory: OrphanMemory;
}

export interface OrphanPlanInput {
  /** This sweep's `orphaned_card` anomalies. */
  readonly orphans: readonly WardenAnomaly[];
  readonly board: WardenBoardRead;
  /** Every session this daemon holds, live and finished. */
  readonly fleet: readonly WardenSessionView[];
  readonly memory: OrphanMemory;
  /** Whether the Warden is on: off, nobody is told, but a task that recovered is still cleared. */
  readonly enabled: boolean;
  /** The CLI a ferret or a person actually types. */
  readonly clientName: string;
  readonly nowMs: number;
  /** When nobody looked. */
  readonly asleep?: readonly Asleep[];
}

const flatten = (value: string): string => value.replaceAll(/\s+/gu, ' ').trim();

/** The ways out of an orphaned task, as commands. */
const remedies = (view: TaskView, assignee: string, cli: string): string =>
  `Say that you have it (\`${cli} notice take ${view.id}\`): then nobody asks again while you work, for a day at most. ` +
  `Resume its ferret (\`${cli} resume ${assignee}\`), hand the task to another ferret (\`${cli} task assign ${view.id} <ferret>\`), or drop it (\`${cli} task drop ${view.id} --reason "<why>"\`).`;

/** What became of a ferret, for a reader who is not an engineer: it finished, failed, or is gone. */
const endedWords = (sessionId: string, fleet: ReadonlyMap<string, WardenSessionView>): string => {
  const session = fleet.get(sessionId);
  if (session === undefined) return 'is no longer on this machine';
  return session.state.status === 'failed' ? 'has failed' : 'has finished';
};

const TASK_LINE_TAIL = (lane: string): string =>
  ` is waiting in ${lane}, but no ferret is assigned, so nothing will happen to it.`;

/**
 * The one line that names an orphaned task: its reference, title and lane, and what that means. It is a row of the
 * machine item, so it has to fit a push body: a long title gives way, never the ending.
 */
function orphanTaskLine(view: TaskView): string {
  const ref = formatTaskRef(view);
  const tail = TASK_LINE_TAIL(laneName(view));
  const room = Math.max(24, AGENDA_PUSH_BODY_LENGTH - ref.length - 1 - tail.length);
  return flatten(`${ref} ${clipAtWord(flatten(view.title), room)}${tail}`);
}

/**
 * The queued message to the task's lead: its owner ferret, or — when that one is gone — the lead above it, who is told
 * whose task it is.
 */
function orphanOwnerMessage(
  view: TaskView,
  fleet: ReadonlyMap<string, WardenSessionView>,
  cli: string,
  to: string,
): string {
  const assignee = effectiveAssignee(view);
  const owns = to === view.owner;
  return (
    `${owns ? 'Your task' : `The task ${ferretRef(view.owner, fleet)} owned`} ${formatTaskRef(view)} "${flatten(view.title)}" has no ferret working on it. It is waiting in ${laneName(view)}, ` +
    `but its ferret ${ferretRef(assignee, fleet)} ${endedWords(assignee, fleet)}, so nothing will happen to it. ` +
    `${owns ? 'You own the task' : 'You lead its owner'}, so pick it up. ${remedies(view, assignee, cli)} ` +
    NO_ANSWER
  );
}

/** The same word with the end of the first turn of its lead, once that was seen. */
const withTurn = (told: OrphanTold, turned: number | undefined): OrphanTold =>
  turned === undefined || told.turned !== undefined ? told : { ...told, turned: isoFromMs(turned) };

/** The title of the machine item: one task, or how many. */
export const orphanTitle = (count: number): string =>
  count === 1 ? 'A task has nobody working on it' : `${String(count)} tasks have nobody working on them`;

/** A task as a row of the machine item. */
const orphanedTask = (view: TaskView, assignee: string, since: string): OrphanedTask => ({
  id: view.id,
  assignee,
  line: orphanTaskLine(view),
  waitingSince: since,
});

/**
 * Whom to tell about each orphaned task this sweep, which tasks the machine item lists, which per-card asks to
 * close, and what to remember. Deterministic: the same inputs give the same plan in the same order.
 */
export function planOrphanEscalations(input: OrphanPlanInput): OrphanPlan {
  const fleet = new Map(input.fleet.map(session => [session.config.id, session]));
  const views = new Map(input.board.views.map(view => [view.id, view]));
  const alive = (sessionId: string): boolean => {
    const session = fleet.get(sessionId);
    return session !== undefined && !isTerminalStatus(session.state.status);
  };
  const tell: OrphanMessage[] = [];
  const list: OrphanedTask[] = [];
  const resolve: OrphanResolution[] = [];
  const memory: Record<string, OrphanTold> = {};
  const closeAsk = (taskId: TaskId, told: OrphanTold, note: string): void => {
    if (told.via === 'notice') resolve.push({ taskId, sessionId: told.to, sourceRef: orphanTaskAskRef(taskId), note });
  };
  // A task that was on the list already stays remembered. A task joining it now is NOT remembered here: it is
  // remembered once the item that names it has landed (`WardenSweepService.escalateOrphans`), so a refused item
  // names it again, as news, next sweep.
  const listed = (task: OrphanedTask, kept?: OrphanTold): void => {
    list.push(task);
    if (kept !== undefined) memory[task.id] = kept;
  };

  const current = new Set<string>();
  for (const anomaly of input.orphans) {
    const view = anomaly.task === undefined ? undefined : views.get(anomaly.task.id);
    if (view === undefined) continue;
    current.add(view.id);
    const assignee = anomaly.sessionId;
    const told = input.memory[view.id];
    const sameEpisode = told?.assignee === assignee;
    const task = orphanedTask(view, assignee, anomaly.since ?? view.createdAt);
    if (told !== undefined && !sameEpisode)
      closeAsk(view.id, told, 'Closed by the Warden: the task changed hands since.');
    if (sameEpisode && told.via === 'notice') {
      // Already told by a per-card ask: it becomes a row of the list, news there, and the ask is closed.
      closeAsk(view.id, told, 'Closed by the Warden: the orphaned tasks are one item on the machine agenda now.');
      listed(task);
      continue;
    }
    if (sameEpisode && told.via === 'list') {
      listed(task, told);
      continue;
    }
    const ownerAlive = view.owner !== assignee && alive(view.owner);
    // Whoever said last that it has the task, or was told of it last this episode: the next one above that one is next.
    const last = sameEpisode ? told : undefined;
    const take = takeSince(view, last?.at, last?.to);
    // Told a lead that lives and still has its time: nobody else is told.
    if (take === undefined && last !== undefined) {
      const { turned, has } = timeOf(last, fleet.get(last.to), input.nowMs, input.asleep);
      if (has) {
        memory[view.id] = withTurn(last, turned);
        continue;
      }
    }
    if (!input.enabled) {
      if (sameEpisode) memory[view.id] = told;
      continue;
    }
    // The owner ferret when it is alive; else its lead, or that lead's lead (`leadOf` skips the finished). One the owner chats with too:
    // it is that ferret's work, so the ferret hears it, and the owner only when no ferret is left.
    // The task's own ferret had it: its lead is the first to hear, as ever.
    const from = take?.by === assignee ? undefined : (take?.by ?? last?.to);
    const lead = from !== undefined ? leadOf(from, fleet) : ownerAlive ? view.owner : leadOf(view.owner, fleet);
    if (lead !== undefined) {
      tell.push({
        taskId: view.id,
        assignee,
        sessionId: lead,
        message: orphanOwnerMessage(view, fleet, input.clientName, lead),
        fallback: task,
      });
      continue;
    }
    listed(task);
  }

  for (const [taskId, told] of Object.entries(input.memory)) {
    if (current.has(taskId)) continue;
    // Not orphaned only because its lead was told, or a ferret says that it has it: the same episode, remembered while the board says so.
    const stands = input.board.stands?.get(taskId);
    if (told.via === 'owner' && (stands === 'lead-told' || stands === 'has-it'))
      memory[taskId] = withTurn(told, timeOf(told, fleet.get(told.to), input.nowMs, input.asleep).turned);
    else closeAsk(taskId, told, 'Closed by the Warden: a ferret is on the task again, or it left its lane.');
  }

  return { tell, list, resolve, memory };
}

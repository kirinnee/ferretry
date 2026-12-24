/**
 * WHICH APPROVED TASKS START THEIR ROUNDS NOW. The board is the queue: every make task at work whose owner said yes is planned by the
 * SAME scheduler as everything else (order, dependencies, blocks, places, money, deadlines), in a pass of its own that comes first. What it
 * picks is then a holding like any other, so the ordinary plan after it counts those places as taken and is not changed by it.
 *
 * - A start takes the places of every ferret it launches at once (its builder and its reviewers), or it waits.
 * - At most `roundsAtOnce` tasks of the machine have their rounds at the same time. Runs started by hand count; none is refused for it.
 * - Every task that does not start says why, in words the owner reads.
 */
import type { Instant } from '@ferretry/std';
import type { RoundsWeight, Task, TaskId, WorkConfig } from '../../../contract/index.ts';
import { isOpen } from './intent.ts';
import type { Holding } from './occupancy.ts';
import { roundsKeyOf, ownersYes, roundsStart, type RoundsStartFacts } from './rounds-start.ts';
import { plan } from './scheduler.ts';
import { isWorkTask, type PlanFacts, toScheduleInput, type WorkTask } from './to-scheduler.ts';

/** What the planner asks about one task (the reconciler asks the same, right before the start). */
export interface RoundsLook {
  /** The task with the text of its plan. */
  readonly task: WorkTask;
  readonly facts: RoundsStartFacts;
}

export interface RoundsPlanPorts {
  readonly look: (id: TaskId, live: ReadonlySet<string>) => Promise<RoundsLook | undefined>;
  readonly weigh: (task: TaskId, project: string) => Promise<RoundsWeight>;
}

export interface RoundsWait {
  readonly task: TaskId;
  readonly why: string;
  /** Something it needs cannot be read: nothing says that this ever ends. */
  readonly unread?: true;
}

export interface RoundsPlan {
  readonly starts: readonly { readonly task: TaskId; readonly version: number }[];
  readonly waits: readonly RoundsWait[];
  /** The places the starts of this pass take, for the plan that follows. */
  readonly holdings: readonly Holding[];
  /** What each start, and each order that is still open, launches in all, its lead counted when it holds the task. */
  readonly weights: ReadonlyMap<TaskId, number>;
}

/** The most ferrets one start launches: a builder, two reviewers and the lead that is started again for them. */
const MOST_FERRETS = 4;

/** A task stalled on its way back to work stands where it goes: a free place is what it waits for. */
const atWork = (task: WorkTask): WorkTask =>
  task.work.stage === 'stalled' && task.work.resumeTo === 'work'
    ? { ...task, work: { ...task.work, stage: 'work' } }
    : task;

const isWaiting = (task: WorkTask): boolean => task.dropped === null && atWork(task).work.stage === 'work';

const wordsOf = (error: unknown): string => String(error instanceof Error ? error.message : error);

/**
 * The ferrets of the runs that go on which are not live yet (a reviewer comes after the build). Their places are kept already; one row for each
 * makes the day's money count them too, or two tasks together would pass a limit each of them stays under.
 */
const toCome = (
  holdings: readonly Holding[],
  running: ReadonlyMap<string, number>,
  makes: readonly WorkTask[],
): readonly Holding[] =>
  makes.flatMap(task => {
    const here = holdings.filter(row => row.task === task.id && row.closed !== true).length;
    return Array.from({ length: Math.max(0, (running.get(task.id) ?? 0) - here) }, (_, each) => ({
      ferret: `${task.id}#to-come-${String(each + 1)}`,
      task: task.id,
      project: task.projectId,
      round: true,
      intent: true as const,
    }));
  });

export const planRounds = async (
  at: {
    readonly tasks: readonly Task[];
    /** The facts of the ordinary plan: who holds what, what runs, what was spent. */
    readonly facts: PlanFacts;
    readonly live: ReadonlySet<string>;
    readonly now: Instant;
    readonly work: WorkConfig;
    /** Whether a start may be committed for the task: its project is not left alone, and a spend limit over it could be read. */
    readonly spendable: (id: TaskId) => boolean;
    /** The one task that is asked about; absent, every task. */
    readonly only?: TaskId | undefined;
  },
  ports: RoundsPlanPorts,
): Promise<RoundsPlan> => {
  const makes = at.tasks.filter(isWorkTask).filter(task => task.work.kind === 'make');
  const running = at.facts.startFerrets ?? new Map<string, number>();
  const ordered = makes.filter(task => isOpen(task.work.intent) && task.work.intent.kind === 'rounds');
  const waits: RoundsWait[] = [];
  const weights = new Map<TaskId, number>();
  /** The lead that holds the task is one of the ferrets the run's reservation is filled by. */
  const reserve = (task: WorkTask, ferrets: number): void =>
    void weights.set(task.id, ferrets + (task.assignee !== null && at.live.has(task.assignee) ? 1 : 0));

  const weigh = async (task: WorkTask): Promise<RoundsWeight> =>
    await ports
      .weigh(task.id, task.projectId)
      .catch((error: unknown) => ({ why: `who builds and who reviews could not be read: ${wordsOf(error)}` }));

  /** One place for each ferret of a start but the first, which its order holds: money and places are then counted for all of them. */
  const others = (task: WorkTask, key: string, ferrets: number): readonly Holding[] =>
    Array.from({ length: ferrets - 1 }, (_, each) => ({
      ferret: `${key}#${String(each + 2)}`,
      task: task.id,
      project: task.projectId,
      round: false,
      intent: true as const,
    }));
  const underWay: Holding[] = [];
  for (const task of ordered) {
    const weight = await weigh(task);
    // An order that is out keeps its places also when nobody can say how many.
    const ferrets = 'ferrets' in weight ? weight.ferrets : MOST_FERRETS;
    reserve(task, ferrets);
    underWay.push(...others(task, task.work.intent?.key ?? task.id, ferrets));
    waits.push({ task: task.id, why: 'its rounds are being started' });
  }

  const wanted = new Map<TaskId, { readonly version: number; readonly ferrets: number }>();
  for (const task of makes) {
    if (at.only !== undefined && task.id !== at.only) continue;
    if (!isWaiting(task) || running.has(task.id) || isOpen(task.work.intent)) continue;
    const no = (why: string, unread?: true): void =>
      void waits.push({ task: task.id, why, ...(unread === undefined ? {} : { unread }) });
    const yes = ownersYes(task);
    if (!yes.start) {
      no(yes.why);
      continue;
    }
    const standing = at.facts.cannotStart?.get(task.id);
    if (standing !== undefined) {
      no(standing);
      continue;
    }
    try {
      const look = await ports.look(task.id, at.live);
      if (look === undefined) continue;
      const may = roundsStart(atWork(look.task), look.facts);
      if (!may.start) {
        no(may.why, may.unread);
        continue;
      }
      const weight = await weigh(task);
      if ('why' in weight) no(weight.why, true);
      else wanted.set(task.id, { version: may.version, ferrets: weight.ferrets });
    } catch (error) {
      no(`what it needs could not be read: ${wordsOf(error)}`, true);
    }
  }

  const none = { starts: [], waits, holdings: underWay, weights };
  if (wanted.size === 0) return none;
  const input = toScheduleInput(at.tasks, {
    ...at.facts,
    holdings: [...at.facts.holdings, ...underWay, ...toCome(at.facts.holdings, running, makes)],
    dispatching: true,
    startFerrets: new Map([...running, ...weights]),
    // Every other task is somebody else's here: it holds the places it holds, and is not planned.
    keep: new Set(at.tasks.filter(task => !wanted.has(task.id)).map(task => task.id)),
    starts: new Map([...wanted].map(([id, start]) => [id, start.ferrets])),
  });
  if (!input.ok) return { ...none, waits: [...waits, ...[...wanted.keys()].map(task => ({ task, why: input.error }))] };

  const made = plan(input.value, at.now);
  const picked = made.assign.map(each => each.card).filter(id => wanted.has(id));
  // A run counts wherever its task stands: one started by hand, or one whose task failed or was put away while its ferrets still work.
  const inRounds = at.facts.holdings.filter(row => row.round).map(row => row.task);
  const busy = new Set([...running.keys(), ...ordered.map(task => task.id), ...inRounds]);
  const room = Math.max(0, at.work.roundsAtOnce - busy.size);
  const starts = picked.filter(at.spendable).slice(0, room);
  const starting = new Set(starts);
  const stalled = new Map(made.stalled.map(each => [each.card, each.why]));
  for (const id of wanted.keys()) {
    if (starting.has(id)) continue;
    const unread = !stalled.has(id) && picked.includes(id) && !at.spendable(id);
    waits.push({
      task: id,
      ...(unread ? { unread } : {}),
      why:
        stalled.get(id) ??
        (!picked.includes(id)
          ? 'something it depends on is not done yet'
          : at.spendable(id)
            ? `${String(at.work.roundsAtOnce)} tasks at once is the most the board starts by itself`
            : 'what was spent today could not be read, and a limit stands'),
    });
  }
  const byId = new Map(makes.map(task => [task.id, task]));
  const holdings = starts.flatMap(id => {
    const task = byId.get(id) as WorkTask;
    const { version, ferrets } = wanted.get(id) as { version: number; ferrets: number };
    reserve(task, ferrets);
    const key = roundsKeyOf(id, version);
    const first = { ferret: key, task: id, project: task.projectId, round: false, intent: true as const };
    return [first, ...others(task, key, ferrets)];
  });
  return {
    starts: starts.map(task => ({ task, version: wanted.get(task)?.version as number })),
    waits,
    holdings: [...underWay, ...holdings],
    weights,
  };
};

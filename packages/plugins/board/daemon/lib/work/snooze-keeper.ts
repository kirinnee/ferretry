/**
 * WAKING SNOOZED TASKS: looked at on every tick of the board's sweep. What is stored decides, never a timer, so a time that passed while
 * the computer was off, and a merge nobody was running to see, are both found at the first look after the start.
 *
 * Said once: the line to the task's ferret goes out FIRST, under an id made of the task and the snooze's own start, and the wake is
 * written after it. A stop between the two says the same line again under the same id, which delivers it once. A line is only sent to a
 * ferret that is alive: a wake never starts a ferret somebody stopped. What starts an approved task afterwards is the planner, as ever.
 *
 * When no end can come any more the task stays asleep (starting costs money, and nobody said yes to starting on a wait that failed): its
 * ferret is told, or the owner is asked when no ferret is alive on it. That is marked on the snooze, so it is said once.
 */
import {
  endedUnbuilt,
  formatTaskRef,
  SNOOZE_KIND,
  type Task,
  type TaskId,
  type WorkSnooze,
} from '../../../contract/index.ts';
import type { BoardDiagnostics } from '../board/index.ts';
import { effectiveAssignee } from '../board/authority.ts';
import { targetEvents } from '../board/graph.ts';
import { movedLane } from '../board/task-actions.ts';
import type { Effects } from './effects.ts';
import { judgeSnooze, type SnoozeFacts } from './snooze.ts';
import { awake } from './snooze-service.ts';

const DAEMON = { kind: 'daemon' } as const;

/** Where the tasks this one's snooze names stand, read from the store. The same event frees a `done-after` dependency (`targetEvents`). */
export const taskStandings = async (
  task: Task,
  get: (id: TaskId) => Promise<Task | undefined>,
): Promise<SnoozeFacts['task']> => {
  const named = (task.work.snooze?.ends ?? []).flatMap(end => (end.kind === 'done' ? [end.task as TaskId] : []));
  const read = new Map(await Promise.all(named.map(async id => [id as string, await get(id)] as const)));
  return id => {
    const target = read.get(id);
    if (target === undefined || target.dropped !== null || endedUnbuilt(target)) return 'ended';
    return targetEvents(target).done ? 'done' : 'open';
  };
};

export interface SnoozeKeeperPorts {
  /** The open tasks; only those that sleep are looked at. */
  readonly candidates: () => Promise<readonly Task[]>;
  readonly write: Effects['write'];
  readonly changed: Effects['changed'];
  readonly now: () => string;
  /** What the ends of this task's snooze are judged by. */
  readonly factsFor: (task: Task) => Promise<Omit<SnoozeFacts, 'now'>>;
  readonly alive: (ferret: string) => Promise<boolean>;
  /** One line to a live ferret; `false` when it was held back (the owner's own chat). The same id is delivered once, however often it is sent. */
  readonly say: (ferret: string, line: string, sendId: string, task: TaskId) => Promise<boolean>;
  /** Asks the owner what becomes of a task whose wait can never end and that no live ferret holds, once per snooze; `false`: nowhere to ask. */
  readonly ask: (task: Task, snooze: WorkSnooze, reasons: readonly string[]) => Promise<boolean>;
  /** The questions still open, by task: read once after a start, so one that ended while the daemon was off is closed too. */
  readonly questions: () => Promise<ReadonlyMap<TaskId, string>>;
  /** That question is over: the task does not sleep on that snooze any more. */
  readonly settle: (task: TaskId, since: string) => Promise<void>;
  readonly diagnostics: BoardDiagnostics;
}

export interface SnoozeReport {
  readonly woke: readonly TaskId[];
  readonly never: readonly TaskId[];
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export class SnoozeKeeper {
  /** The snoozes somebody was told can never end: one that is gone from the board closes its question. Unread until the first tick. */
  private told: Map<TaskId, string> | undefined;

  constructor(private readonly ports: SnoozeKeeperPorts) {}

  async tick(signal?: AbortSignal): Promise<SnoozeReport> {
    const woke: TaskId[] = [];
    const never: TaskId[] = [];
    const tasks = await this.ports.candidates();
    await this.settleGone(tasks);
    for (const task of tasks) {
      signal?.throwIfAborted();
      const { snooze } = task.work;
      if (snooze === undefined) continue;
      // One task that cannot be read or written never keeps the others asleep: it is tried again at the next tick.
      try {
        const verdict = judgeSnooze(snooze, { ...(await this.ports.factsFor(task)), now: this.ports.now() });
        if (verdict.kind === 'woke') {
          await this.wake(task, snooze, verdict.reason);
          woke.push(task.id);
        } else if (verdict.kind === 'never' && snooze.toldAt === undefined) {
          if (await this.neverComes(task, snooze, verdict.reasons)) never.push(task.id);
        }
      } catch (error) {
        signal?.throwIfAborted();
        this.ports.diagnostics.warn(`could not look at the snooze of &${task.id}: ${messageOf(error)}`);
      }
    }
    return { woke, never };
  }

  private async settleGone(tasks: readonly Task[]): Promise<void> {
    const told = new Map(
      tasks.flatMap(({ id, work: { snooze } }) => (snooze?.toldAt === undefined ? [] : [[id, snooze.since] as const])),
    );
    const known = this.told ?? (await this.openQuestions());
    // Not readable now: read again at the next tick, and nothing else waits for it.
    if (known === undefined) return;
    for (const [id, since] of known) {
      if (told.get(id) === since) continue;
      try {
        await this.ports.settle(id, since);
      } catch (error) {
        // Kept, so the next tick tries again.
        if (!told.has(id)) told.set(id, since);
        this.ports.diagnostics.warn(`could not close the question about &${id}: ${messageOf(error)}`);
      }
    }
    this.told = told;
  }

  private async openQuestions(): Promise<ReadonlyMap<TaskId, string> | undefined> {
    try {
      return await this.ports.questions();
    } catch (error) {
      this.ports.diagnostics.warn(`could not read the open questions about snoozed tasks: ${messageOf(error)}`);
      return undefined;
    }
  }

  private async wake(task: Task, snooze: WorkSnooze, reason: string): Promise<void> {
    const ferret = effectiveAssignee(task);
    if (await this.ports.alive(ferret))
      await this.ports.say(
        ferret,
        `${formatTaskRef(task)} is awake: ${reason}.`,
        `board-snooze:${task.id}:${snooze.since}:woke`,
        task.id,
      );
    await this.change(task, snooze, current =>
      movedLane(
        current,
        awake(current),
        { type: 'unblocked', kind: SNOOZE_KIND, reason },
        { now: this.ports.now(), actor: DAEMON },
      ),
    );
  }

  private async neverComes(task: Task, snooze: WorkSnooze, reasons: readonly string[]): Promise<boolean> {
    const ferret = effectiveAssignee(task);
    const key = `board-snooze:${task.id}:${snooze.since}:never`;
    const ref = formatTaskRef(task);
    const heard =
      (await this.ports.alive(ferret)) &&
      (await this.ports.say(
        ferret,
        `${ref} waits for something that can never come: ${reasons.join('; ')}. It stays asleep. Give it another wait with fy task snooze, wake it with fy task wake, or drop it.`,
        key,
        task.id,
      ));
    // Nobody heard it and nowhere to ask: it is not marked as told, so the next look tries again.
    if (!heard && !(await this.ports.ask(task, snooze, reasons))) return false;
    await this.change(task, snooze, current => ({
      ...current,
      work: { ...current.work, snooze: { ...snooze, toldAt: this.ports.now() } },
    }));
    // Noted now, not at the next tick: the task may wake before that.
    this.told?.set(task.id, snooze.since);
    return true;
  }

  /** Writes only while the task still sleeps on the SAME snooze: one that was woken or put off again meanwhile is left alone. */
  private async change(task: Task, snooze: WorkSnooze, next: (current: Task) => Task): Promise<void> {
    let written: Task | undefined;
    await this.ports.write(task.id, async current => {
      if (current === undefined || current.work.snooze?.since !== snooze.since) return { task: null, result: false };
      written = next(current);
      return { task: written, result: true };
    });
    if (written !== undefined) this.ports.changed([written]);
  }
}

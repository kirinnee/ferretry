/**
 * WORK THAT BEGAN UNSAID (docs/board.md "Only a lead moves a task"). A plan with its yes stands in Ready until a ferret is on it. The ferret that owns the
 * task often just goes on, and says so to nobody: its first changed file, or its first commit, is told to it as one line, with the command that puts it on the task.
 *
 * EVIDENCE, NOT INFERENCE: only what the ferret did itself, after the task last moved or changed hands. So what a
 * person set by hand is never turned round by something from before; where a person took the ferret off, only a person or a claim puts somebody on it. Reading moves nothing. A task that waits on another one, or is held for the owner, stays.
 * Only the task the ferret has in focus: a change for another wish says nothing of this one. Silence when unsure.
 */
import type { Task, TaskId } from '../../../contract/index.ts';
import type { TranscriptEvent } from '../board/transcript-events.ts';
import { BOARD_CHECK_TAIL, commandOf, lastTurn, type Turn } from '../board/turn-check.ts';
import { namedByCommands, turnWrites } from './built-first.ts';

/** Its own commit names no file: it counts when git knows of a change as well. */
const COMMIT = /\bgit\b(?:\s+-[cC]\s+\S+)*\s+commit\b/u;

/** The last who took the task from its ferret with nobody after it was a person. */
const emptiedByHand = (task: Pick<Task, 'history'>): boolean => {
  const last = task.history.findLast(event => event.type === 'assigned');
  return last?.type === 'assigned' && last.to === null && last.actor.kind === 'owner';
};

/** A task at work with nobody on it, that `ferret` owns. */
export const mayBegin = (
  task: Pick<Task, 'work' | 'dropped' | 'assignee' | 'owner' | 'history'>,
  ferret: string,
): boolean =>
  task.dropped === null &&
  task.work.stage === 'work' &&
  task.work.ownerHold === undefined &&
  task.assignee === null &&
  task.owner === ferret &&
  !emptiedByHand(task);

/** When the task last moved or changed hands: only what is younger counts. */
const settled = (task: Pick<Task, 'history'>) =>
  task.history.findLast(event => event.type === 'staged' || event.type === 'assigned');
export const settledAt = (task: Pick<Task, 'history' | 'createdAt'>): string => settled(task)?.at ?? task.createdAt;

const after = (at: string | undefined, since: string): boolean => Date.parse(at ?? '') > Date.parse(since);

/** What of a turn happened after `since`; an event with no time of its own has the time its turn began. */
const youngerThan = (turn: Turn, since: string): Turn => ({
  ...turn,
  events: turn.events.filter(event => after(event.timestamp ?? turn.startedAt, since)),
  startedAt: after(turn.startedAt, since) ? turn.startedAt : since,
});

/** The shell commands of a turn that did not fail. */
const commandsThatWent = (turn: Turn): readonly string[] => {
  const failed = new Set(
    turn.events.flatMap(event => (event.kind === 'tool-result' && event.result.isError ? [event.result.callId] : [])),
  );
  return turn.events.flatMap(event =>
    event.kind === 'tool-call' && !failed.has(event.call.id) ? (commandOf(event.call.input) ?? []) : [],
  );
};

export interface WorkBeginsPorts {
  /** Its folder; `undefined`: the ferret or its folder cannot be read. */
  readonly folder: (ferret: string) => Promise<string | undefined>;
  /** The task the ferret has in focus, with its history. */
  readonly onIt: (ferret: string) => Promise<Task | undefined>;
  readonly tail: (ferret: string, limit: number) => Promise<readonly TranscriptEvent[]>;
  readonly changedSince: (ferret: string, folder: string, since: string) => Promise<readonly string[]>;
  readonly waits: (task: Task) => Promise<boolean>;
  /** It was seen: a line in the task's story and one for its lead, once for each `round` of the task. */
  readonly began: (task: Task, round: number) => Promise<void>;
  /** The open tasks, and the ferrets in the middle of a turn: a long turn is not waited for. */
  readonly tasks: () => Promise<readonly Task[]>;
  readonly working: () => Promise<ReadonlySet<string>>;
  readonly warn: (message: string) => void;
}

export class WorkBegins {
  /** The rounds that were told: nobody reads a conversation again for one. */
  private readonly told = new Map<TaskId, number>();

  constructor(private readonly ports: WorkBeginsPorts) {}

  /** Looks once at what the ferret did. Never rejects. */
  async look(ferret: string): Promise<void> {
    try {
      const task = await this.ports.onIt(ferret);
      if (task === undefined || !mayBegin(task, ferret)) return;
      const round = settled(task)?.seq ?? 0;
      if (this.told.get(task.id) === round) return;
      const since = settledAt(task);
      const turn = youngerThan(lastTurn(await this.ports.tail(ferret, BOARD_CHECK_TAIL)), since);
      if (turn.events.length === 0 || !(await this.changed(ferret, turn)) || (await this.ports.waits(task))) return;
      await this.ports.began(task, round);
      this.told.set(task.id, round);
    } catch (error) {
      this.ports.warn(
        `whether ${ferret} began its task was not seen: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** On the Board's clock: the ferrets in the middle of a turn that own a task with nobody on it. Never rejects. */
  async tick(): Promise<void> {
    try {
      const owners = new Set(
        (await this.ports.tasks()).filter(task => mayBegin(task, task.owner)).map(task => task.owner),
      );
      if (owners.size === 0) return;
      const working = await this.ports.working();
      for (const ferret of owners) if (working.has(ferret)) await this.look(ferret);
    } catch (error) {
      this.ports.warn(
        `the tasks with nobody on them were not looked at: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async changed(ferret: string, turn: Turn): Promise<boolean> {
    const folder = await this.ports.folder(ferret);
    if (folder === undefined) return false;
    const writes = turnWrites(turn, folder);
    if (writes.files.length > 0) return true;
    const committed = commandsThatWent(turn).some(command => COMMIT.test(command));
    if ((writes.commands.length === 0 && !committed) || turn.startedAt === undefined) return false;
    // Git says what is changed in the ferret's own folder: a commit elsewhere, or one that was refused, leaves nothing there.
    const changed = await this.ports.changedSince(ferret, folder, turn.startedAt);
    return committed ? changed.length > 0 : namedByCommands(changed, writes.commands).length > 0;
  }
}

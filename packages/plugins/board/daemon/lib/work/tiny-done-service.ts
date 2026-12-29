/**
 * WHEN A TINY TASK ENDS BY ITSELF (`tiny-done.ts` is the rule). The end of a ferret's turn puts the tasks it holds on a short list; once the ferret has been quiet
 * for the same half minute the result item waits, the Board looks once: moved, or left until its next turn ends. Nothing is stored.
 */
import { formatTaskRef, type Task, type TaskId } from '../../../contract/index.ts';
import { effectiveAssignee } from '../board/index.ts';
import type { OwnItem } from './job-result.ts';
import { isNotCommitted } from './not-committed.ts';
import type { RealChange } from './real-change.ts';
import { sinceStepBack } from './step-back.ts';
import { endsByItself, toldAtWork, workBegan, workIsThere } from './tiny-done.ts';

export interface TinyDonePorts {
  readonly get: (id: TaskId) => Promise<Task | undefined>;
  /** Every task at work or waiting to go on there; read once after a start. */
  readonly atWork: () => Promise<readonly Task[]>;
  /** The open tasks this ferret holds itself. */
  readonly heldBy: (ferret: string) => Promise<readonly TaskId[]>;
  readonly now: () => number;
  readonly working: (ferret: string) => Promise<boolean>;
  readonly own: (ferret: string, task: TaskId) => Promise<readonly OwnItem[]>;
  /** The tasks a watch runs on; `undefined`: nobody can say now. */
  readonly watched: () => Promise<readonly string[]>;
  readonly change: (task: Task) => Promise<RealChange>;
  /** Whether its ferret was asked just now if it is still tiny (`outgrown.ts`), which is once; `atDone`: it would end now. */
  readonly outgrown: (id: TaskId, atDone: boolean) => Promise<boolean>;
  /** Says on that item that the change is not committed and asks what to do; `false`: it says so already, or takes nothing more. */
  readonly sayNotCommitted: (item: OwnItem, ferret: string, key: string) => Promise<boolean>;
  /** Moves it to done as its ferret's own done does; an open pull request or dependency holds it there too. */
  readonly finish: (id: TaskId) => Promise<void>;
  readonly warn: (message: string) => void;
}

/** After a turn ends the agenda reminder may still send the ferret on. */
const QUIET_MS = 30_000;

export class TinyDoneService {
  private readonly waiting = new Set<TaskId>();
  private readonly ended = new Map<string, number>();
  private started = false;

  constructor(private readonly ports: TinyDonePorts) {}

  async turnEnded(ferret: string): Promise<void> {
    this.ended.set(ferret, this.ports.now());
    for (const id of await this.ports.heldBy(ferret)) this.waiting.add(id);
  }

  /** On the Board's clock. Never rejects. */
  async tidy(): Promise<void> {
    if (!this.started) {
      try {
        for (const task of await this.ports.atWork()) if (endsByItself(task)) this.waiting.add(task.id);
        this.started = true;
      } catch (error) {
        this.ports.warn(`the tiny tasks at work were not looked at after the start: ${String(error)}`);
      }
    }
    for (const id of [...this.waiting])
      try {
        if (await this.look(id)) this.waiting.delete(id);
      } catch (error) {
        // It stays on the list: the clock tries again.
        this.ports.warn(`whether ${formatTaskRef({ id })} is finished was not looked at: ${String(error)}`);
      }
  }

  /** Whether it is settled until its ferret's next turn ends. */
  private async look(id: TaskId): Promise<boolean> {
    const task = await this.ports.get(id);
    if (task === undefined || !endsByItself(task)) return true;
    const ferret = effectiveAssignee(task);
    if (this.ports.now() - (this.ended.get(ferret) ?? 0) < QUIET_MS || (await this.ports.working(ferret))) return false;
    // Done would end what still runs on it (a watch), and he would never hear what it sees. Asked first and again on every tick; who cannot say throws, and it waits.
    if ((await this.ports.watched()).includes(id)) return false;
    // Only after a turn since this start: the question starts a ferret that ended, and a restart of the daemon must not wake every one with an old task.
    const asks = async (atDone: boolean): Promise<boolean> =>
      this.ended.has(ferret) && (await this.ports.outgrown(id, atDone));
    // Asked after the turn that made it large, before he has to press anything about it.
    if (await asks(false)) return true;
    const alone = (await this.ports.heldBy(ferret)).every(held => held === id);
    // What he read before the task went back is about the work of then.
    const own = (await this.ports.own(ferret, id)).filter(item => sinceStepBack(task, item.at));
    const told = toldAtWork(id, workBegan(task), own, alone);
    if (told === undefined || told === 'waits') return true;
    const change = await this.ports.change(task);
    if (change.kind === 'later') return false;
    if (!workIsThere(told, change)) return true;
    // He decides about the commit first: with that question open it is not over. His answer starts a turn, and its end comes back here.
    if (
      told.answered === undefined &&
      isNotCommitted(change) === true &&
      (await this.ports.sayNotCommitted(told, ferret, `${id}:${String(this.ports.now())}`))
    )
      return true;
    if (await asks(true)) return true;
    await this.ports.finish(id);
    return true;
  }
}

/**
 * WHEN A TINY TASK'S RESULT IS TOLD (`tiny-done.ts` is the rule). The end of a ferret's turn puts the tasks it holds on a short list; once the ferret has been quiet
 * for the same half minute a result waits (`job-result-service.ts`), the Board looks once: its lead gets a line, or it is left until its next turn ends.
 */
import { formatTaskRef, type Task, type TaskId } from '../../../contract/index.ts';
import { effectiveAssignee } from '../board/index.ts';
import type { OwnItem } from './job-result.ts';
import { isNotCommitted } from './not-committed.ts';
import type { RealChange } from './real-change.ts';
import { ShortList } from './short-list.ts';
import { sinceStepBack } from './step-back.ts';
import { isToldOnItsItem, toldAtWork, workBegan, workIsThere } from './tiny-done.ts';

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
  /** Whether its lead was asked just now if it is still tiny (`outgrown.ts`), which is once. */
  readonly outgrown: (id: TaskId) => Promise<boolean>;
  /** Says on that item that the change is not committed and asks what to do; `false`: it says so already, or takes nothing more. */
  readonly sayNotCommitted: (item: OwnItem, ferret: string, key: string) => Promise<boolean>;
  /** The owner has the result and the task stands at work: a line in its story and one for its lead, once for each `round` at work. */
  readonly told: (task: Task, round: number) => Promise<void>;
  readonly warn: (message: string) => void;
}

/** After a turn ends the agenda reminder may still send the ferret on. */
const QUIET_MS = 30_000;

export class TinyDoneService {
  private readonly waiting = new ShortList();
  private readonly ended = new Map<string, number>();
  private started = false;

  constructor(private readonly ports: TinyDonePorts) {}

  async turnEnded(ferret: string): Promise<void> {
    this.ended.set(ferret, this.ports.now());
    for (const id of await this.ports.heldBy(ferret)) this.waiting.note(id);
  }

  /** On the Board's clock. Never rejects. */
  async tidy(): Promise<void> {
    if (!this.started) {
      try {
        for (const task of await this.ports.atWork()) if (isToldOnItsItem(task)) this.waiting.note(task.id);
        this.started = true;
      } catch (error) {
        this.ports.warn(`the tiny tasks at work were not looked at after the start: ${String(error)}`);
      }
    }
    for (const { id, settled } of this.waiting.taken())
      try {
        if (await this.look(id)) settled();
      } catch (error) {
        // It stays on the list: the clock tries again.
        this.ports.warn(`whether ${formatTaskRef({ id })} is finished was not looked at: ${String(error)}`);
      }
  }

  /** Whether it is settled until its ferret's next turn ends. */
  private async look(id: TaskId): Promise<boolean> {
    const task = await this.ports.get(id);
    if (task === undefined || !isToldOnItsItem(task)) return true;
    const ferret = effectiveAssignee(task);
    if (this.ports.now() - (this.ended.get(ferret) ?? 0) < QUIET_MS || (await this.ports.working(ferret))) return false;
    // What still runs on it (a watch) is not over. Asked first and again on every tick; who cannot say throws, and it waits.
    if ((await this.ports.watched()).includes(id)) return false;
    // Asked after the turn that made it large, before he has to press anything about it.
    if (this.ended.has(ferret) && (await this.ports.outgrown(id))) return true;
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
    await this.ports.told(task, task.history.findLast(event => event.type === 'staged')?.seq ?? 0);
    return true;
  }
}

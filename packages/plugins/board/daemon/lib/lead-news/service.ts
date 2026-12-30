/**
 * AN EVENT TELLS, IT MOVES NOTHING (docs/board.md "Only a lead moves a task"). What happened to a task waits here as one line until its lead gets a message
 * anyway, and is laid beside that one, several in one. It sends nothing, so it wakes nobody.
 *
 * WHO HEARS IT is asked when a message goes in: the ferret that owns the task; where that one has ended for good, ITS lead, and so on up. Every message of
 * every ferret asks, so who started whom comes first, and how a ferret ended is looked up only for the ones between the owner and the ferret that asks. A lead that
 * said done and is written to again reads what happened since. A line whose task moved meanwhile is no news and is dropped: the lead was faster.
 *
 * What happened stands in the task's own story as well, so a lost line loses nothing but the reminder.
 */
import { MAX_NEWS_LINE, type NewsLine, type Task, type TaskId } from '../../../contract/index.ts';
import type { SerialRun } from '../projects/serial.ts';
import { backAtWork } from '../work/slot-wait.ts';
import { newsWords } from './words.ts';

/** How many lines one message carries; the rest waits for the next one. */
const AT_ONCE = 8;
const QUEUE = 'lead-news';
/** A word that comes later than this may be thrown away by the one that asked (`WORK_RULE_WAIT_MS` of Ferrets), so the lines are left for the next message. */
const IN_TIME_MS = 1_000;

export interface LeadNewsPorts {
  readonly serial: SerialRun;
  readonly lines: () => Promise<readonly NewsLine[]>;
  readonly keep: (lines: readonly NewsLine[]) => Promise<void>;
  readonly tasks: (ids: readonly TaskId[]) => Promise<readonly Task[]>;
  /** The ferret and those above it, nearest first: who started whom, and nothing of how they are. */
  readonly lineage: (ferret: string) => Promise<readonly string[]>;
  /** Whether it has ended for good. Throws while nobody can tell. */
  readonly isOver: (ferret: string) => Promise<boolean>;
  readonly nowMs: () => number;
}

/** Whether the line still says something its lead does not know. A task the scheduler lets wait for a slot has not been moved by its lead. */
const isNews = (line: NewsLine, task: Task | undefined): task is Task =>
  task !== undefined &&
  task.dropped === null &&
  backAtWork(task).work.stage === line.stage &&
  (line.unheld !== true || task.assignee === null);

export class LeadNews {
  constructor(private readonly ports: LeadNewsPorts) {}

  /** Keeps `line` for the lead of `task`, in the place of an older one about the same thing. */
  async add(task: Task, key: string, line: string, unheld = false): Promise<void> {
    await this.ports.serial.run(QUEUE, async () => {
      const others = (await this.ports.lines()).filter(each => each.task !== task.id || each.key !== key);
      const kept: NewsLine = {
        ...{ task: task.id, key, line: line.slice(0, MAX_NEWS_LINE), stage: backAtWork(task).work.stage },
        ...(unheld ? { unheld: true as const } : {}),
      };
      await this.ports.keep([...others, kept]);
    });
  }

  /** What `ferret` reads beside the message that goes in now. Each line is given once. */
  async take(ferret: string): Promise<string | undefined> {
    const asked = this.ports.nowMs();
    return await this.ports.serial.run(QUEUE, async () => {
      const lines = await this.ports.lines();
      if (lines.length === 0) return undefined;
      const tasks = new Map((await this.ports.tasks([...new Set(lines.map(each => each.task))])).map(t => [t.id, t]));
      const hears = new Map<string, Promise<boolean>>();
      const given: string[] = [];
      const left: NewsLine[] = [];
      for (const line of lines) {
        const task = tasks.get(line.task);
        if (!isNews(line, task)) continue;
        const isForIt = hears.get(task.owner) ?? this.isFor(ferret, task.owner);
        hears.set(task.owner, isForIt);
        if (given.length < AT_ONCE && (await isForIt)) given.push(line.line);
        else left.push(line);
      }
      if (this.ports.nowMs() - asked > IN_TIME_MS) return undefined;
      if (left.length !== lines.length) await this.ports.keep(left);
      return given.length === 0 ? undefined : newsWords(given);
    });
  }

  /** Whether `ferret`, which gets a message now, is the nearest one there for what `owner` leads. `false` also while nobody can tell: the line waits. */
  private async isFor(ferret: string, owner: string): Promise<boolean> {
    try {
      const line = await this.ports.lineage(owner);
      if (!line.includes(ferret)) return false;
      for (const nearer of line.slice(0, line.indexOf(ferret))) if (!(await this.ports.isOver(nearer))) return false;
      return true;
    } catch {
      return false;
    }
  }
}

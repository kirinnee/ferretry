/**
 * AN EVENT TELLS, IT MOVES NOTHING (docs/board.md "Only a lead moves a task"). What happened to a task waits here as one line until its lead gets a message
 * anyway, and is laid beside that one, several in one. It sends nothing, so it wakes nobody.
 *
 * WHO HEARS IT is asked when a message goes in, never before: the ferret that owns the task; where that one has ended for good, ITS lead, and so on up. With
 * nobody left the line waits. A line whose task moved meanwhile is no news and is dropped: the lead was faster.
 *
 * What happened stands in the task's own story as well, so a lost line loses nothing but the reminder.
 */
import { MAX_NEWS_LINE, type NewsLine, type Task, type TaskId } from '../../../contract/index.ts';
import type { SerialRun } from '../projects/serial.ts';
import { newsWords } from './words.ts';

/** How many lines one message carries; the rest waits for the next one. */
const AT_ONCE = 8;
const QUEUE = 'lead-news';

export interface LeadNewsPorts {
  readonly serial: SerialRun;
  readonly lines: () => Promise<readonly NewsLine[]>;
  readonly keep: (lines: readonly NewsLine[]) => Promise<void>;
  readonly tasks: (ids: readonly TaskId[]) => Promise<readonly Task[]>;
  /** The ferret itself, or the nearest one above it that has not ended for good; `undefined`: nobody, or nobody can tell now. */
  readonly hears: (owner: string) => Promise<string | undefined>;
}

/** Whether the line still says something its lead does not know. */
const isNews = (line: NewsLine, task: Task | undefined): task is Task =>
  task !== undefined &&
  task.dropped === null &&
  task.work.stage === line.stage &&
  (line.unheld !== true || task.assignee === null);

export class LeadNews {
  constructor(private readonly ports: LeadNewsPorts) {}

  /** Keeps `line` for the lead of `task`, in the place of an older one about the same thing. */
  async add(task: Task, key: string, line: string, unheld = false): Promise<void> {
    await this.ports.serial.run(QUEUE, async () => {
      const others = (await this.ports.lines()).filter(each => each.task !== task.id || each.key !== key);
      const kept: NewsLine = {
        ...{ task: task.id, key, line: line.slice(0, MAX_NEWS_LINE), stage: task.work.stage },
        ...(unheld ? { unheld: true as const } : {}),
      };
      await this.ports.keep([...others, kept]);
    });
  }

  /** What `ferret` reads beside the message that goes in now. Each line is given once. */
  async take(ferret: string): Promise<string | undefined> {
    return await this.ports.serial.run(QUEUE, async () => {
      const lines = await this.ports.lines();
      if (lines.length === 0) return undefined;
      const tasks = new Map((await this.ports.tasks([...new Set(lines.map(each => each.task))])).map(t => [t.id, t]));
      const hears = new Map<string, Promise<string | undefined>>();
      const given: string[] = [];
      const left: NewsLine[] = [];
      for (const line of lines) {
        const task = tasks.get(line.task);
        if (!isNews(line, task)) continue;
        const who = hears.get(task.owner) ?? this.ports.hears(task.owner);
        hears.set(task.owner, who);
        if (given.length < AT_ONCE && (await who) === ferret) given.push(line.line);
        else left.push(line);
      }
      if (left.length !== lines.length) await this.ports.keep(left);
      return given.length === 0 ? undefined : newsWords(given);
    });
  }
}

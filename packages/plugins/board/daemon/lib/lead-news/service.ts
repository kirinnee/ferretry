/**
 * AN EVENT TELLS, IT MOVES NOTHING (docs/board.md "Only a lead moves a task"). What happened to a task waits here as one line until its lead gets a message
 * anyway, and is laid beside that one, several in one. Where none comes for ten minutes the lines go by themselves, all for one lead in one message: only to a lead
 * that runs and does nothing, so nobody is started for it; not while an item about the task waits for the owner, whose answer is that message; and once for a task.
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
/** How long a line waits for a message to go beside, counted while the daemon runs. */
const NEWS_WAIT_MS = 10 * 60_000;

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
  /** Whether an item about the task waits for the owner. */
  readonly asksOwner: (task: Task) => Promise<boolean>;
  /** Whether it runs and is in no turn, and is one the Board writes to: a helper is not. */
  readonly isQuiet: (ferret: string) => Promise<boolean>;
  /** Whether a line about this task went out by itself before. */
  readonly wentAlone: (task: TaskId) => Promise<boolean>;
  readonly markAlone: (task: TaskId, ferret: string) => Promise<void>;
  /** `stopped`: it did not get it. The same `key` is one message. */
  readonly send: (ferret: string, text: string, key: string, task: TaskId) => Promise<'stopped' | undefined>;
  readonly warn: (message: string) => void;
}

const idOf = (line: NewsLine): string => `${line.task} ${line.key} ${line.line}`;

/** Whether the line still says something its lead does not know. A task the scheduler lets wait for a slot has not been moved by its lead. */
const isNews = (line: NewsLine, task: Task | undefined): task is Task =>
  task !== undefined &&
  task.dropped === null &&
  backAtWork(task).work.stage === line.stage &&
  (line.unheld !== true || task.assignee === null);

export class LeadNews {
  /** Since when each kept line waits, as this run of the daemon saw it. */
  private readonly since = new Map<string, number>();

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

  /** On the Board's clock. Never rejects: what fails waits for the next look, or for a message of the lead. */
  async tidy(): Promise<void> {
    try {
      for (const [ferret, lines] of await this.due()) await this.sendAlone(ferret, lines);
    } catch (error) {
      this.ports.warn(`the lines that wait for a lead were not looked at: ${String(error)}`);
    }
  }

  /** The lines that waited long enough, by the lead that hears them now. */
  private async due(): Promise<ReadonlyMap<string, readonly NewsLine[]>> {
    const lines = await this.ports.lines();
    const now = this.ports.nowMs();
    const kept = new Set(lines.map(idOf));
    for (const id of this.since.keys()) if (!kept.has(id)) this.since.delete(id);
    for (const id of kept) if (!this.since.has(id)) this.since.set(id, now);
    const waited = lines.filter(line => now - (this.since.get(idOf(line)) ?? now) >= NEWS_WAIT_MS);
    const found = new Map<string, NewsLine[]>();
    if (waited.length === 0) return found;
    const tasks = new Map((await this.ports.tasks([...new Set(waited.map(each => each.task))])).map(t => [t.id, t]));
    for (const line of waited) {
      const task = tasks.get(line.task);
      if (!isNews(line, task) || (await this.ports.wentAlone(task.id)) || (await this.ports.asksOwner(task))) continue;
      const lead = await this.leadNow(task.owner);
      if (lead === undefined || !(await this.ports.isQuiet(lead))) continue;
      const its = found.get(lead) ?? [];
      if (its.length < AT_ONCE) found.set(lead, [...its, line]);
    }
    return found;
  }

  /** Taken off the list first: the message that goes in now would lay them beside itself. */
  private async sendAlone(ferret: string, due: readonly NewsLine[]): Promise<void> {
    const ids = new Set(due.map(idOf));
    const mine = await this.ports.serial.run(QUEUE, async () => {
      const lines = await this.ports.lines();
      // One that went beside a message meanwhile is not there any more.
      const taken = lines.filter(line => ids.has(idOf(line)));
      if (taken.length > 0) await this.ports.keep(lines.filter(line => !ids.has(idOf(line))));
      return taken;
    });
    const [first] = mine;
    if (first === undefined) return;
    const text = newsWords(mine.map(each => each.line));
    const got = await this.ports
      .send(
        ferret,
        text,
        `lead-news.${mine.map(each => `${each.task}-${each.key}-${each.stage}`).join('+')}`,
        first.task,
      )
      .catch((error: unknown) => {
        this.ports.warn(`the lines for ${ferret} wait for its next message: ${String(error)}`);
        return 'stopped' as const;
      });
    if (got === 'stopped') {
      await this.ports.serial.run(QUEUE, async () => await this.ports.keep([...mine, ...(await this.ports.lines())]));
      return;
    }
    for (const task of new Set(mine.map(each => each.task))) await this.ports.markAlone(task, ferret);
  }

  /** The nearest one that is there for what `owner` leads; `undefined`: none, or nobody can tell now. */
  private async leadNow(owner: string): Promise<string | undefined> {
    try {
      for (const each of await this.ports.lineage(owner)) if (!(await this.ports.isOver(each))) return each;
    } catch {
      return undefined;
    }
    return undefined;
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

/**
 * THE LINES THAT WAIT FOR THEIR FERRET. `judge` says whether a line after the owner's answer may be sent now: it may to one that
 * runs (the lead, or whoever has the task when the lead does not run), and to a stopped one that it may start (`line-rule.ts`). One that may not is kept, noted on the task and, where work
 * should go on, said ONCE to the one ferret that hears for it, else on the task (`line-word.ts`). `look` sends each as soon as it may.
 *
 * A stop after the answer is the newer word, and Asks looks once more before it types. GAP: a change, and an answer to a design, keep no time while they
 * wait: a ferret the owner stops while nobody can read whether it runs, or while nobody can be told of it, is started by the line all the same.
 */
import type { Instant } from '@ferretry/std';
import { type HeldLine, MAX_HELD_LINE, type Task, type TaskId } from '../../../contract/index.ts';
import type { SerialRun } from '../projects/serial.ts';
import type { LeadStop } from './lead-stop.ts';
import { type LineFacts, lineRule } from './line-rule.ts';
import { isPhase, rank } from './step-back.ts';

export interface SaidLine
  extends Pick<HeldLine, 'version' | 'line' | 'sendId'>,
    Pick<LineFacts, 'answeredAt' | 'nothingToDo' | 'verb'> {
  readonly task: Pick<Task, 'id' | 'owner'>;
  /** Said beside a line that waits already, never in its place: that one holds an answer of the owner's. */
  readonly joins?: string;
  /** The approved task still waits on another one: a lead that does not run hears THESE words, once it is free. */
  readonly onceFree?: string;
}

export interface LeadLinesPorts {
  readonly serial: SerialRun;
  readonly task: (id: TaskId) => Promise<Task | undefined>;
  /** Whether the task still waits on another one. */
  readonly waits: (task: Task) => Promise<boolean>;
  /** When the owner answered this version of the task's design; `undefined`: nobody knows. */
  readonly designAnswered: (task: TaskId, version: number) => Promise<string | undefined>;
  readonly lead: (ferret: string) => Promise<LineFacts['lead']>;
  /** The live ferret that has the task, as its page says it; it throws while nobody can tell. */
  readonly holder: (task: TaskId) => Promise<string | undefined>;
  readonly held: {
    lines(): Promise<readonly HeldLine[]>;
    /** `false`: it could not be kept, and trying again does not help. */
    keep(task: TaskId, line: HeldLine | undefined): Promise<boolean>;
  };
  /** Sends as the owner: it starts a stopped ferret. The same send id is one line. */
  readonly tell: (ferret: string, line: string, sendId: string) => Promise<void>;
  readonly note: (task: TaskId, text: string, requestId: string) => Promise<void>;
  /** Says that it reached nobody and answers the key of that; the same trouble is said once. `kept`: whether the words go out by themselves later. */
  readonly say: (task: Task, held: HeldLine, stop: LeadStop, kept: boolean) => Promise<string>;
  /** It goes on, or is over: what stands on the task about it says nothing true any more. */
  readonly over: (task: TaskId) => Promise<void>;
  readonly warn: (message: string) => void;
}

const QUEUE = 'held-lines';
const wordsOf = (error: unknown): string => String(error instanceof Error ? error.message : error);

/** A line over the limit could not be kept at all. What the owner wrote with the answer comes last in it and stands whole on the task, so its end is cut, and the ferret told so. */
const fitting = (line: string, task: TaskId): string => {
  const cut = `\n(cut here: all their words stand on the task: fy task show ${task})`;
  return line.length <= MAX_HELD_LINE ? line : `${line.slice(0, MAX_HELD_LINE - cut.length)}${cut}`;
};

/** "Not now" is known by its send id, as a line about a design is: the file has no word of its own for it. */
const NOT_NOW = /^(?:spec|design)-park-/u;
const verbOf = (held: HeldLine): LineFacts['verb'] => (NOT_NOW.test(held.sendId) ? 'park' : held.verb);

/** Whether work on the task goes on, so that a "not now" from before is over. */
const isBegun = (task: Task): boolean => isPhase(task.work.stage) && rank(task.work.stage) >= rank('work');

/** Whether the answer still means something: that plan is the one the task has, and nobody put the task aside. */
const stillMeant = (task: Task | undefined, held: HeldLine, saidAfterTheEnd: boolean): task is Task =>
  task !== undefined &&
  task.dropped === null &&
  // A line about a design names the design's version, not the spec's.
  (held.sendId.startsWith('design-') || task.work?.spec?.version === held.version) &&
  (task.work.stage !== 'done' || saidAfterTheEnd) &&
  // "Do not go on" is over as soon as the task goes on, and every other word once it is put aside.
  (verbOf(held) === 'park' ? !isBegun(task) : task.work.stage !== 'parked');

export class LeadLines {
  /** Why the word about a task did not go on when it was last tried: every look tries again, and the log says it once. */
  private readonly lastFailed = new Map<TaskId, string>();

  constructor(private readonly ports: LeadLinesPorts) {}

  /** The ferret the caller sends it to now; nothing when it is kept or noted. */
  async judge(said: SaidLine): Promise<string | undefined> {
    return await this.ports.serial.run(QUEUE, async () => {
      const { id } = said.task;
      const known = await this.heldOf(id);
      // The same answer once more.
      if (known?.sendId === said.sendId) return undefined;
      if (known !== undefined && said.joins !== undefined) {
        const line = known.line.includes(said.joins) ? known.line : `${known.line}\n${said.joins}`;
        if (line.length > MAX_HELD_LINE || !(await this.ports.held.keep(id, { ...known, line })))
          await this.note(said, 'it could not be kept for its ferret: tell it yourself');
        return undefined;
      }
      const { lead, hears } = await this.standing(said.task);
      const rule = lineRule({ ...said, waits: said.onceFree !== undefined, lead, newest: true });
      if (known !== undefined) await this.drop(known);
      if (rule.do === 'tell') return hears;
      const { verb } = said;
      if (rule.do === 'hold') {
        const { version, sendId } = said;
        const held: HeldLine = {
          task: id,
          version,
          verb: verb === 'approve' ? verb : 'change',
          line: fitting(said.onceFree ?? said.line, id),
          sendId,
        };
        const kept = await this.ports.held.keep(id, held);
        await this.note(
          said,
          !kept
            ? 'it could not be kept for its ferret: tell it yourself'
            : verb === 'park'
              ? 'kept: its ferret reads it when it runs next'
              : said.onceFree !== undefined
                ? 'its ferret goes on once the task is free'
                : rule.stop === undefined
                  ? 'its ferret cannot be read yet: it goes to it as soon as it can'
                  : 'it waits until its ferret runs again',
        );
        await this.sayUnheard(held, rule.stop, kept).catch((error: unknown) => this.later(held, error));
      } else await this.note(said, 'its ferret does not run, so it was not told');
      return undefined;
    });
  }

  /** Sends what waits to every ferret that may hear it now, and says what stands in the way of the others. */
  async look(): Promise<void> {
    await this.ports.serial.run(QUEUE, async () => {
      for (const held of await this.ports.held.lines())
        await this.one(held).catch((error: unknown) => this.later(held, error));
    });
  }

  /**
   * Whether the owner said it of a task that was done already: its design may wait past the end, and then their word is news. One from before the end
   * is over with it. By the kept times, never by the story: that holds only its newest notes. A comment asks for something whenever it is written.
   */
  private async saidAfterTheEnd(task: Task | undefined, held: HeldLine): Promise<boolean> {
    if (task?.work.stage !== 'done' || !held.sendId.startsWith('design-')) return false;
    if (held.sendId.startsWith('design-comments-')) return true;
    const end = task.history.findLast(each => each.type === 'staged' && each.to === 'done')?.at;
    const answered = await this.ports.designAnswered(held.task, held.version);
    return end !== undefined && answered !== undefined && Date.parse(answered) >= Date.parse(end);
  }

  private async one(held: HeldLine): Promise<void> {
    const task = await this.ports.task(held.task);
    if (!stillMeant(task, held, await this.saidAfterTheEnd(task, held))) return await this.drop(held);
    // The yes to a spec that waits on another task is the yes to go on when that is done; the design's says to write the spec, which waits for nothing.
    const specYes = held.verb === 'approve' && !held.sendId.startsWith('design-');
    if (specYes && (await this.ports.waits(task))) return;
    const { lead, hears } = await this.standing(task);
    const rule = lineRule({
      verb: verbOf(held),
      nothingToDo: false,
      waits: false,
      lead,
      newest: held.asked === undefined,
      answeredAt: specYes ? task.work.spec?.approved?.at : undefined,
    });
    if (rule.do === 'tell') {
      await this.ports.tell(hears, held.line, held.sendId);
      return await this.drop(held);
    }
    if (rule.do === 'hold') await this.sayUnheard(held, rule.stop);
  }

  private async sayUnheard(held: HeldLine, stop: LeadStop | undefined, kept = true): Promise<void> {
    if (stop === undefined) return;
    if (held.asked?.code === stop.code && held.asked.at === stop.at) return;
    // It was said who stopped it. That nobody can tell now is no news.
    if (held.asked !== undefined && stop.code === 'unknown-stop') return;
    const task = await this.ports.task(held.task);
    if (!stillMeant(task, held, await this.saidAfterTheEnd(task, held))) return;
    const key = await this.ports.say(task, held, stop, kept);
    const asked = { key, code: stop.code, ...(stop.at === undefined ? {} : { at: stop.at as Instant }) };
    await this.ports.held.keep(held.task, { ...held, asked });
  }

  private async drop(held: HeldLine): Promise<void> {
    // The task first: a crash between the two finds it again with the line.
    if (held.asked !== undefined) await this.ports.over(held.task);
    await this.ports.held.keep(held.task, undefined);
    this.lastFailed.delete(held.task);
  }

  private async heldOf(task: TaskId): Promise<HeldLine | undefined> {
    return (await this.ports.held.lines()).find(each => each.task === task);
  }

  /**
   * Who hears the words, and whether that one runs. The lead does; when it does not run and ANOTHER live ferret has the task, that one: two on one task cost
   * twice and work against each other. While nobody can tell who has it, nobody is started.
   */
  private async standing(
    task: Pick<Task, 'id' | 'owner'>,
  ): Promise<{ readonly lead: LineFacts['lead']; readonly hears: string }> {
    const hears = task.owner;
    try {
      const lead = await this.ports.lead(task.owner);
      const other = lead === 'running' ? undefined : await this.ports.holder(task.id);
      return other === undefined ? { lead, hears } : { lead: 'running', hears: other };
    } catch {
      return { lead: 'unread', hears };
    }
  }

  private async note({ task, line, sendId }: SaidLine, what: string): Promise<void> {
    await this.ports.note(task.id, `${line} (${what})`.slice(0, 2000), `board.spec-held.${sendId}`);
  }

  private later(held: HeldLine, error: unknown): void {
    const message = `what the owner decided about ${held.task} waits, and is tried again: ${wordsOf(error)}`;
    if (this.lastFailed.get(held.task) !== message) this.ports.warn(message);
    this.lastFailed.set(held.task, message);
  }
}

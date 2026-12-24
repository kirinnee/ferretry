/**
 * THE LINES THAT WAIT FOR A STOPPED FERRET. `judge` says whether a line after the owner's answer may be sent now; one that may not is kept, noted on the
 * task and, where work should go on, asked about in ONE item with ONE press: Start. `look` sends each once its ferret runs again, by whatever way.
 *
 * GAP: a ferret that is stopped between the look and the send (about a second), or while Asks tries a send again, is started by the line all the same.
 * Closing it needs a kind of caller of the board's own in Mailbox, which never starts a stopped ferret.
 */
import type { Instant } from '@ferretry/std';
import type { HeldLine, Task, TaskId } from '../../../contract/index.ts';
import type { SerialRun } from '../projects/serial.ts';
import { type LineFacts, lineRule, type LineTrouble } from './line-rule.ts';

/** How long a ferret may take to come up after the owner pressed Start, before that is told. */
export const START_WITHIN_MS = 10 * 60_000;

export interface SaidLine
  extends Pick<HeldLine, 'version' | 'line' | 'sendId' | 'wakes'>,
    Pick<LineFacts, 'goesOn' | 'verb'> {
  readonly task: Pick<Task, 'id' | 'owner'>;
}

export interface LeadLinesPorts {
  readonly now: () => Instant;
  readonly serial: SerialRun;
  readonly task: (id: TaskId) => Promise<Task | undefined>;
  readonly lead: (ferret: string) => Promise<LineFacts['lead']>;
  readonly held: {
    lines(): Promise<readonly HeldLine[]>;
    keep(task: TaskId, line: HeldLine | undefined): Promise<void>;
  };
  /** Sends as the owner: it starts a stopped ferret. The same send id is one line. */
  readonly tell: (ferret: string, line: string, sendId: string) => Promise<void>;
  readonly note: (task: TaskId, text: string, requestId: string) => Promise<void>;
  /** Asks the owner about it and answers the question's key; the same trouble is one question. */
  readonly ask: (task: Task, held: HeldLine, trouble: LineTrouble) => Promise<string>;
  readonly close: (key: string) => Promise<void>;
  readonly warn: (message: string) => void;
}

const QUEUE = 'held-lines';
const wordsOf = (error: unknown): string => String(error instanceof Error ? error.message : error);

/** Whether the answer still means something: that plan is the one the task has, and nobody put the task aside. */
const stillMeant = (task: Task | undefined, held: HeldLine): task is Task =>
  task !== undefined &&
  task.dropped === null &&
  task.work?.spec?.version === held.version &&
  task.work.stage !== 'done' &&
  task.work.stage !== 'parked';

export class LeadLines {
  constructor(private readonly ports: LeadLinesPorts) {}

  /** `tell`: the caller sends it. `done`: it is kept, noted, or said by the start of the rounds. */
  async judge(said: SaidLine): Promise<'tell' | 'done'> {
    return await this.ports.serial.run(QUEUE, async () => {
      const { id } = said.task;
      const known = await this.heldOf(id);
      // The same answer once more.
      if (known?.sendId === said.sendId) return 'done';
      const rule = lineRule({ ...said, lead: await this.leadOf(said.task.owner) });
      if (known !== undefined) await this.drop(known);
      if (rule.do === 'tell') return 'tell';
      if (rule.do === 'nothing') return 'done';
      const { verb } = said;
      if (rule.do === 'hold' && verb !== 'park') {
        const { version, line, sendId, wakes } = said;
        const held: HeldLine = { task: id, version, verb, line, sendId, wakes };
        await this.ports.held.keep(id, held);
        await this.note(said, 'it waits until its ferret runs again');
        await this.askAbout(held, rule.trouble).catch((error: unknown) => this.later(held, error));
      } else await this.note(said, 'its ferret does not run, so it was not told');
      return 'done';
    });
  }

  /** Sends what waits to every ferret that runs again, and asks about what stands in the way of the others. */
  async look(): Promise<void> {
    await this.ports.serial.run(QUEUE, async () => {
      for (const held of await this.ports.held.lines())
        await this.one(held).catch((error: unknown) => this.later(held, error));
    });
  }

  /** The owner's word on the question. `over`: nothing waits for that version any more. */
  async say(
    task: TaskId,
    version: number,
    said: 'start' | 'leave',
    at: Instant,
    answer: string,
  ): Promise<'applied' | 'over'> {
    return await this.ports.serial.run(QUEUE, async () => {
      const held = await this.heldOf(task);
      const now = await this.ports.task(task);
      if (held?.version !== version || !stillMeant(now, held)) return 'over';
      if (said === 'leave') {
        await this.ports.held.keep(task, { ...held, left: true });
        return 'applied';
      }
      // A name of its own: the owner pressed again because the first did not start it.
      await this.ports.tell(now.owner, held.line, `spec-start-${answer}`);
      const { left: _left, ...rest } = held;
      await this.ports.held.keep(task, { ...rest, pressed: at });
      return 'applied';
    });
  }

  async waits(task: TaskId, version: number): Promise<boolean> {
    return (await this.heldOf(task))?.version === version;
  }

  private async one(held: HeldLine): Promise<void> {
    const task = await this.ports.task(held.task);
    if (!stillMeant(task, held)) return await this.drop(held);
    const lead = await this.leadOf(task.owner);
    if (held.pressed !== undefined) {
      // The line went out with the press: it is not sent a second time.
      if (lead === 'running') return await this.drop(held);
      if (Date.parse(this.ports.now()) - Date.parse(held.pressed) < START_WITHIN_MS) return;
      const why = 'you pressed Start, and its ferret did not come up within ten minutes (its page says why)';
      return await this.askAbout(held, { code: 'not-up', why, at: held.pressed });
    }
    const rule = lineRule({ verb: held.verb, goesOn: 'lead', wakes: held.wakes, lead });
    if (rule.do === 'tell') {
      await this.ports.tell(task.owner, held.line, held.sendId);
      return await this.drop(held);
    }
    if (rule.do === 'hold') await this.askAbout(held, rule.trouble);
  }

  private async askAbout(held: HeldLine, trouble: LineTrouble | undefined): Promise<void> {
    if (trouble === undefined || held.left === true) return;
    if (held.asked?.code === trouble.code && held.asked.at === trouble.at) return;
    const task = await this.ports.task(held.task);
    if (!stillMeant(task, held)) return;
    const { asked: before } = held;
    const key = await this.ports.ask(task, held, trouble);
    if (before !== undefined && before.key !== key) await this.ports.close(before.key);
    const asked = { key, code: trouble.code, ...(trouble.at === undefined ? {} : { at: trouble.at as Instant }) };
    await this.ports.held.keep(held.task, { ...held, asked });
  }

  private async drop(held: HeldLine): Promise<void> {
    // The question first: a crash between the two finds it again with the line.
    if (held.asked !== undefined) await this.ports.close(held.asked.key);
    await this.ports.held.keep(held.task, undefined);
  }

  private async heldOf(task: TaskId): Promise<HeldLine | undefined> {
    return (await this.ports.held.lines()).find(each => each.task === task);
  }

  private async leadOf(ferret: string): Promise<LineFacts['lead']> {
    return await this.ports.lead(ferret).catch(() => 'unread' as const);
  }

  private async note({ task, line, sendId }: SaidLine, what: string): Promise<void> {
    await this.ports.note(task.id, `${line} (${what})`.slice(0, 2000), `board.spec-held.${sendId}`);
  }

  private later(held: HeldLine, error: unknown): void {
    this.ports.warn(`what the owner decided about ${held.task} waits, and is tried again: ${wordsOf(error)}`);
  }
}

/**
 * THE LINES THAT WAIT FOR A STOPPED FERRET. `judge` says whether a line after the owner's answer may be sent now; one that may not is kept, noted on the
 * task and, where work should go on, asked about in ONE item. `look` sends each once its ferret runs again, by whatever way.
 *
 * GAP: a ferret that is stopped between the look and the send (about a second), or while Asks tries a send again, is started by the line all the same.
 * Closing it needs a kind of caller of the board's own in Mailbox, which never starts a stopped ferret.
 */
import type { Instant } from '@ferretry/std';
import { type HeldLine, MAX_HELD_LINE, type Task, type TaskId } from '../../../contract/index.ts';
import type { SerialRun } from '../projects/serial.ts';
import type { LeadStop } from './lead-stop.ts';
import { type LineFacts, lineRule } from './line-rule.ts';

export interface SaidLine
  extends Pick<HeldLine, 'version' | 'line' | 'sendId'>,
    Pick<LineFacts, 'boardStarts' | 'verb'> {
  readonly task: Pick<Task, 'id' | 'owner'>;
  /** Said beside a line that waits already, never in its place: that one holds an answer of the owner's. */
  readonly joins?: string;
}

export interface LeadLinesPorts {
  readonly serial: SerialRun;
  readonly task: (id: TaskId) => Promise<Task | undefined>;
  readonly lead: (ferret: string) => Promise<LineFacts['lead']>;
  readonly held: {
    lines(): Promise<readonly HeldLine[]>;
    /** `false`: it could not be kept, and trying again does not help. */
    keep(task: TaskId, line: HeldLine | undefined): Promise<boolean>;
  };
  /** Sends as the owner: it starts a stopped ferret. The same send id is one line. */
  readonly tell: (ferret: string, line: string, sendId: string) => Promise<void>;
  readonly note: (task: TaskId, text: string, requestId: string) => Promise<void>;
  /** Asks the owner about it and answers the question's key; the same trouble is one question. `kept`: whether the words go out by themselves later. */
  readonly ask: (task: Task, held: HeldLine, stop: LeadStop, kept: boolean) => Promise<string>;
  readonly close: (key: string) => Promise<void>;
  readonly warn: (message: string) => void;
}

const QUEUE = 'held-lines';
const wordsOf = (error: unknown): string => String(error instanceof Error ? error.message : error);

/** Whether the answer still means something: that plan is the one the task has, and nobody put the task aside. */
const stillMeant = (task: Task | undefined, held: HeldLine): task is Task =>
  task !== undefined &&
  task.dropped === null &&
  // A line about a design names the design's version, not the spec's.
  (held.sendId.startsWith('design-') || task.work?.spec?.version === held.version) &&
  task.work.stage !== 'done' &&
  task.work.stage !== 'parked';

export class LeadLines {
  constructor(private readonly ports: LeadLinesPorts) {}

  /** `tell`: the caller sends it. `done`: it is kept or noted. */
  async judge(said: SaidLine): Promise<'tell' | 'done'> {
    return await this.ports.serial.run(QUEUE, async () => {
      const { id } = said.task;
      const known = await this.heldOf(id);
      // The same answer once more.
      if (known?.sendId === said.sendId) return 'done';
      if (known !== undefined && said.joins !== undefined) {
        const line = known.line.includes(said.joins) ? known.line : `${known.line}\n${said.joins}`;
        if (line.length > MAX_HELD_LINE || !(await this.ports.held.keep(id, { ...known, line })))
          await this.note(said, 'it could not be kept for its ferret: tell it yourself');
        return 'done';
      }
      const rule = lineRule({ ...said, lead: await this.leadOf(said.task.owner) });
      if (known !== undefined) await this.drop(known);
      if (rule.do === 'tell') return 'tell';
      const { verb } = said;
      if (rule.do === 'hold' && verb !== 'park') {
        const { version, line, sendId } = said;
        const held: HeldLine = { task: id, version, verb, line, sendId };
        const kept = await this.ports.held.keep(id, held);
        await this.note(
          said,
          kept ? 'it waits until its ferret runs again' : 'it could not be kept for its ferret: tell it yourself',
        );
        await this.askAbout(held, rule.stop, kept).catch((error: unknown) => this.later(held, error));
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

  private async one(held: HeldLine): Promise<void> {
    const task = await this.ports.task(held.task);
    if (!stillMeant(task, held)) return await this.drop(held);
    const lead = await this.leadOf(task.owner);
    const rule = lineRule({ verb: held.verb, boardStarts: false, lead });
    if (rule.do === 'tell') {
      await this.ports.tell(task.owner, held.line, held.sendId);
      return await this.drop(held);
    }
    if (rule.do === 'hold') await this.askAbout(held, rule.stop);
  }

  private async askAbout(held: HeldLine, stop: LeadStop | undefined, kept = true): Promise<void> {
    if (stop === undefined) return;
    if (held.asked?.code === stop.code && held.asked.at === stop.at) return;
    const task = await this.ports.task(held.task);
    if (!stillMeant(task, held)) return;
    const { asked: before } = held;
    const key = await this.ports.ask(task, held, stop, kept);
    if (before !== undefined && before.key !== key) await this.ports.close(before.key);
    const asked = { key, code: stop.code, ...(stop.at === undefined ? {} : { at: stop.at as Instant }) };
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

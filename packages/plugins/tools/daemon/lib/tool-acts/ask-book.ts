import { createHash } from 'node:crypto';
import type { QuestionBook } from '@ferretry/core-asks/contract/v2';
import type { StatePort } from '@ferretry/kernel/contract';
import { TOOL_ASKS_STATE } from '../../../contract/index.ts';

export const hashOf = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');

type Entry = { act: string; identity: string; ask: string; at: number; used: boolean };
const EMPTY = { format: 1 as const, asks: [] as Entry[] };
/** An entry goes when nothing on it can be a yes any more (a question stays open 24 hours, a yes counts 30 minutes). */
const KEEP_MS = 2 * 24 * 3_600_000;
const KEEP = 150;

/**
 * Which question of the agenda belongs to which command, on disk, and whether its yes was used. One file for the machine, every change ONE
 * read-modify-write on its chain. A file that cannot be read is no question: it is put away and begun anew, and the person is asked again.
 */
export class ToolAskBook {
  constructor(
    private readonly state: StatePort,
    private readonly nowMs: () => number,
    /** Closes the question of an act that is asked about something else now. */
    private readonly close: (ask: string) => Promise<void>,
  ) {}

  private async read(): Promise<readonly Entry[]> {
    const read = await this.state.read(TOOL_ASKS_STATE).catch(() => undefined);
    return read?.ok === true ? (read.value?.asks ?? []) : [];
  }

  /** `undefined`: it could not be written, so nothing may follow from it. */
  private async change(fn: (all: readonly Entry[]) => Promise<readonly Entry[]> | readonly Entry[]): Promise<boolean> {
    let ran = false;
    const write = async () =>
      await this.state.update(TOOL_ASKS_STATE, async current => {
        ran = true;
        const before = current ?? EMPTY;
        const after = await fn(before.asks);
        if (after === before.asks) return before;
        return {
          format: 1 as const,
          asks: after.filter(each => this.nowMs() - each.at < KEEP_MS).slice(-KEEP),
        };
      });
    const first = await write();
    if (first.ok) return true;
    if (ran) return false;
    await this.state.remove(TOOL_ASKS_STATE).catch(() => undefined);
    return (await write()).ok;
  }

  /** The book of ONE act (the command as the ferret gave it, who and where) asked as what `identity` says. */
  of(act: string, identity: string): QuestionBook {
    return {
      hold: async next => {
        let ask: string | undefined;
        const written = await this.change(async all => {
          const mine = all.find(entry => entry.act === act);
          // The same command about something else than before (another file, another cluster): the old question lets nothing through.
          if (mine !== undefined && mine.identity !== identity) await this.close(mine.ask);
          const others = all.filter(entry => entry !== mine);
          const same = mine?.identity === identity ? mine : undefined;
          ask = await next(same?.ask);
          if (same?.ask === ask) return all;
          return [...others, { act, identity, ask, at: this.nowMs(), used: false }];
        });
        if (written && ask !== undefined) return { ask };
        // A question nobody wrote down could let nothing through: it does not stay on the agenda.
        if (ask !== undefined) await this.close(ask);
        return { refused: 'The question could not be written down, so nothing was done. Try again in a moment.' };
      },
      used: async ask => (await this.read()).some(entry => entry.ask === ask && entry.used),
      use: async ask => {
        let won = false;
        const written = await this.change(all => {
          const entry = all.find(each => each.ask === ask && each.identity === identity && !each.used);
          won = entry !== undefined;
          return entry === undefined ? all : all.map(each => (each === entry ? { ...each, used: true } : each));
        });
        return won && written;
      },
    };
  }
}

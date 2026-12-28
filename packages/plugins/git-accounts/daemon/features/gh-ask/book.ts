import { createHash } from 'node:crypto';
import type { StatePort } from '@ferretry/kernel/contract';
import { GH_ASK_HOURS, type GhAsks, GhAsksState } from '../../../contract/index.ts';

export const hashOf = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export type Entry = GhAsks['asks'][number];
const EMPTY: GhAsks = { format: 2, asks: [] };
/** Longer than a question and its answer can count together (a "today" can have 25 hours), so an entry goes only when nothing on it is a yes any more. */
const KEEP_MS = (2 * GH_ASK_HOURS + 2) * 3_600_000;
/** The file takes 100: the oldest go first. A used one that went is no yes: its question is not found again. */
const KEEP = 90;

/** What a write came to; `undefined`: it could not be written, so nothing may follow from it. */
type Written = GhAsks | undefined;

/** One ferret's questions on disk ({@link GhAsksState}). A damaged file is no question: it is put away and begun anew. */
export class AskBook {
  constructor(
    private readonly state: StatePort,
    private readonly nowMs: () => number,
  ) {}

  async of(ferret: string): Promise<readonly Entry[]> {
    return await this.read(hashOf(ferret));
  }

  async read(file: string): Promise<readonly Entry[]> {
    const read = await this.state.read(GhAsksState, file).catch(() => undefined);
    return read?.ok === true ? (read.value?.asks ?? []) : [];
  }

  /** One at a time per ferret, so two commands at once see each other's question. What `fn` throws leaves the file as it was. */
  async change(
    ferret: string,
    fn: (asks: readonly Entry[]) => Promise<readonly Entry[]> | readonly Entry[],
  ): Promise<Written> {
    return await this.changeFile(hashOf(ferret), fn);
  }

  /** The names of the files: each the hash of a ferret's id. */
  async files(): Promise<readonly string[]> {
    return await this.state.list(GhAsksState);
  }

  async changeFile(
    name: string,
    fn: (asks: readonly Entry[]) => Promise<readonly Entry[]> | readonly Entry[],
  ): Promise<Written> {
    let ran = false;
    const write = async () =>
      await this.state.update(
        GhAsksState,
        async current => {
          ran = true;
          const before = current ?? EMPTY;
          const after = await fn(before.asks);
          if (after === before.asks) return before;
          return { format: 2 as const, asks: after.filter(each => this.nowMs() - each.at < KEEP_MS).slice(-KEEP) };
        },
        name,
      );
    const first = await write();
    if (first.ok) return first.value;
    // Not written after `fn` did its part: it is not done a second time.
    if (ran) return undefined;
    await this.state.remove(GhAsksState, name).catch(() => undefined);
    const again = await write();
    return again.ok ? again.value : undefined;
  }

  async forget(ferret: string): Promise<void> {
    await this.state.remove(GhAsksState, hashOf(ferret));
  }
}

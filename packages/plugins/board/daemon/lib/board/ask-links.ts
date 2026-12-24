/**
 * ASKS' LINK TO TASKS (docs/agenda.md § Task asks): which open asks carry each task. Asks owns the fact; a task only
 * DERIVES from it (its `openAsks`, and that it is never stale while its ask is open), so the task store holds no copy
 * and answering the ask clears it with no write to the task.
 *
 * A task links the asks a ferret RAISED about it (`fy agenda add --task F9`): "what is waiting on the owner for this
 * task". They are read from the agenda items that name the task (`task`, or `relatedTasks` after a merge). An answered
 * ask is resolved, so it is not read. A notice is context, never an ask, so it is not counted.
 *
 * The read walks every agenda ledger, so it is made ONCE per Asks change (`asks.changed`, `invalidate`), not once per
 * request: until Asks says something changed, a derivation does no Asks read at all.
 */
import type { AskRef } from '../../../contract/index.ts';
import type { Task, TaskId } from '../../../contract/index.ts';
import type { TaskAskLinkSource, TaskAsks } from './ports.ts';

/** The part of an open task ask the link reads. */
export interface OpenTaskAsk {
  /** The ferret whose ledger the ask lives on. */
  readonly ferret: string;
  /** The ask's id on that ledger (`A12`). */
  readonly id: string;
  /** The task it is about. */
  readonly cardId: TaskId;
  /** A notice is context, never an ask. */
  readonly notice?: boolean | undefined;
}

/** What the link reads from Asks: the asks ferrets raised about a task. */
export interface TaskAskReader {
  /** Every open ask a ferret raised about a card, one entry per card it names (`AsksApi.snapshots`). */
  mentioned(): Promise<readonly OpenTaskAsk[]>;
  /** Every open agenda item that asks something and links tasks, one entry for each task. Absent: such items cannot be read. */
  linked?(): Promise<readonly OpenTaskAsk[]>;
}

/** What one read of Asks yielded. Only a read that fully succeeded is kept. */
interface AskReads {
  readonly mentions: readonly OpenTaskAsk[];
  readonly complete: boolean;
  /** Each open ask (by {@link askKey}) and the tasks that carry it; built once with the read. */
  readonly tasksByAsk: ReadonlyMap<string, readonly TaskId[]>;
}

/** One ask on one ferret's ledger, as a map key. */
export const askKey = (ref: AskRef): string => `${ref.ferret}/${ref.id}`;

const tasksByAskOf = (items: readonly OpenTaskAsk[]): ReadonlyMap<string, readonly TaskId[]> => {
  const found = new Map<string, TaskId[]>();
  for (const item of items) {
    if (item.notice === true) continue;
    const key = askKey({ ferret: item.ferret, id: item.id } as AskRef);
    const tasks = found.get(key) ?? [];
    if (!tasks.includes(item.cardId)) tasks.push(item.cardId);
    found.set(key, tasks);
  }
  return found;
};

export class TaskAskLinks implements TaskAskLinkSource {
  /** Bumped by every Asks change, so a read that began before one is never kept as the answer after it. */
  private generation = 0;
  private keptLinked:
    | { readonly generation: number; readonly read: Promise<readonly OpenTaskAsk[] | undefined> }
    | undefined;
  private kept: { readonly generation: number; readonly reads: Promise<AskReads> } | undefined;

  constructor(
    private readonly asks: TaskAskReader,
    private readonly diagnostics: { warn(message: string): void },
  ) {}

  /** Asks changed (`asks.changed`): the next derivation reads it again. */
  invalidate(): void {
    this.generation += 1;
    this.kept = undefined;
    this.keptLinked = undefined;
  }

  async asksFor(tasks: readonly Task[], signal?: AbortSignal): Promise<ReadonlyMap<TaskId, TaskAsks>> {
    signal?.throwIfAborted();
    const wanted = new Set<TaskId>(tasks.map(task => task.id));
    const found = new Map<TaskId, { open: AskRef[] }>();
    const { mentions } = await this.reads();
    signal?.throwIfAborted();
    for (const item of mentions) {
      if (item.notice === true || !wanted.has(item.cardId)) continue;
      const entry = found.get(item.cardId) ?? { open: [] };
      if (entry.open.some(ref => ref.ferret === item.ferret && ref.id === item.id)) continue;
      entry.open.push({ ferret: item.ferret, id: item.id });
      found.set(item.cardId, entry);
    }
    return found;
  }

  /**
   * The tasks that carry each of these asks, by {@link askKey}, from the same kept read of Asks the tasks' own asks come from.
   * `undefined` when that read was incomplete: a partial link would count an ask and its task twice, so it is never given.
   */
  async tasksOf(asks: readonly AskRef[]): Promise<ReadonlyMap<string, readonly TaskId[]> | undefined> {
    const reads = await this.reads();
    if (!reads.complete) return undefined;
    const wanted = new Map<string, readonly TaskId[]>();
    for (const ask of asks) {
      const key = askKey(ask);
      const tasks = reads.tasksByAsk.get(key);
      if (tasks !== undefined) wanted.set(key, tasks);
    }
    return wanted;
  }

  /**
   * How many open asks a task carries, the agenda items that link it among them; `undefined` when they could not all be read, so nobody
   * takes a partial read for none. A read that Asks changed under is made again. `own`: the asks that do not count, looked up only when
   * there are any at all.
   */
  async openOn(task: TaskId, own: () => Promise<ReadonlySet<string>>): Promise<number | undefined> {
    for (let look = 0; look < 3; look += 1) {
      const { generation } = this;
      const [{ mentions, complete }, linked] = [await this.reads(), await this.linkedItems()];
      if (!complete || linked === undefined) return undefined;
      const open = new Map(
        [...mentions, ...linked]
          .filter(item => item.notice !== true && item.cardId === task)
          .map(item => [askKey(item), item.id] as const),
      );
      const except = open.size === 0 ? undefined : await own();
      if (generation !== this.generation) continue;
      return [...open.values()].filter(id => except?.has(id) !== true).length;
    }
    return undefined;
  }

  /** The open agenda items that link tasks, kept until Asks changes like the read below. */
  private linkedItems(): Promise<readonly OpenTaskAsk[] | undefined> {
    const { generation } = this;
    if (this.keptLinked?.generation === generation) return this.keptLinked.read;
    const read = this.read(async () => {
      if (this.asks.linked === undefined) throw new Error('agenda items are not read here');
      return await this.asks.linked();
    });
    this.keptLinked = { generation, read };
    void read.then(items => {
      if (items === undefined && this.keptLinked?.read === read) this.keptLinked = undefined;
    });
    return read;
  }

  /** The kept read of Asks, or a new one every derivation in flight shares. A read that failed is not kept. */
  private reads(): Promise<AskReads> {
    const generation = this.generation;
    if (this.kept?.generation === generation) return this.kept.reads;
    const reads = (async (): Promise<AskReads> => {
      const mentions = await this.read(() => this.asks.mentioned());
      return {
        mentions: mentions ?? [],
        complete: mentions !== undefined,
        tasksByAsk: tasksByAskOf(mentions ?? []),
      };
    })();
    this.kept = { generation, reads };
    void reads.then(done => {
      if (!done.complete && this.kept?.reads === reads) this.kept = undefined;
    });
    return reads;
  }

  /** Asks that cannot be read costs the tasks their asks, never the board read. */
  private async read(read: () => Promise<readonly OpenTaskAsk[]>): Promise<readonly OpenTaskAsk[] | undefined> {
    try {
      return await read();
    } catch (error) {
      this.diagnostics.warn(
        `could not read the asks of the tasks: ${error instanceof Error ? error.message : String(error)}`,
      );
      return undefined;
    }
  }
}

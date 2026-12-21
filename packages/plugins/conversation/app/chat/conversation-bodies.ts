import type { ChatLogRow } from './conversation-rows.ts';

export type BodyReadState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly reason: string }
  | { readonly kind: 'limited' }
  | { readonly kind: 'shortened'; readonly length: number };
interface WholeAnswer {
  readonly row: ChatLogRow;
}
interface BodiesView {
  readonly records: ReadonlyMap<string, ChatLogRow>;
  readonly states: ReadonlyMap<string, BodyReadState>;
}
const sameVersion = (a: ChatLogRow, b: ChatLogRow): boolean =>
  a.version.epoch === b.version.epoch && a.version.seq === b.version.seq;

/** Whole records belong to this open chat and this generation, never to the shared store's resume window. */
export class ConversationBodies {
  readonly #listeners = new Set<() => void>();
  readonly #pending = new Map<string, Promise<void>>();
  readonly #owners = new Map<string, Set<symbol | undefined>>();
  #view: BodiesView = { records: new Map(), states: new Map() };
  #generation = 0;
  #stopped = false;
  #active = 0;
  readonly #queue: {
    readonly row: ChatLogRow;
    readonly key: string;
    readonly generation: number;
    readonly done: () => void;
  }[] = [];
  constructor(private readonly read: (id: string) => Promise<WholeAnswer>) {}
  readonly get = (): BodiesView => this.#view;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
  #say(records: ReadonlyMap<string, ChatLogRow>, states: ReadonlyMap<string, BodyReadState>): void {
    this.#view = { records, states };
    for (const listener of this.#listeners) listener();
  }
  overlay(rows: readonly ChatLogRow[], view: BodiesView = this.#view): readonly ChatLogRow[] {
    if (view.records.size === 0) return rows;
    return rows.map(row => {
      const full = view.records.get(row.id);
      return full !== undefined && sameVersion(full, row) ? full : row;
    });
  }
  load(row: ChatLogRow, owner?: symbol): Promise<void> {
    if (this.#stopped) return Promise.resolve();
    const owners = this.#owners.get(row.id) ?? new Set<symbol | undefined>();
    owners.add(owner);
    this.#owners.set(row.id, owners);
    const full = this.#view.records.get(row.id);
    if (full !== undefined && sameVersion(row, full)) return Promise.resolve();
    const key = JSON.stringify([row.id, row.version]);
    const held = this.#pending.get(key);
    if (held !== undefined) return held;
    const generation = this.#generation;
    this.#say(this.#view.records, new Map(this.#view.states).set(row.id, { kind: 'loading' }));
    const pending = new Promise<void>(done => {
      this.#queue.push({ row, key, generation, done });
    });
    this.#pending.set(key, pending);
    this.#drain();
    return pending;
  }
  #drain(): void {
    while (!this.#stopped && this.#active < 3 && this.#queue.length > 0) {
      const task = this.#queue.shift()!;
      this.#active++;
      void this.#read(task.row, task.generation).finally(() => {
        this.#active--;
        if (task.generation === this.#generation) this.#pending.delete(task.key);
        task.done();
        this.#drain();
      });
    }
  }
  async #read(row: ChatLogRow, generation: number): Promise<void> {
    await this.read(row.id)
      .then(answer => {
        if (this.#stopped || generation !== this.#generation) return;
        if (answer.row.id !== row.id || !sameVersion(answer.row, row))
          throw new Error('The conversation record changed while its full text was loading.');
        const records = new Map(this.#view.records).set(row.id, answer.row);
        const states = new Map(this.#view.states);
        states.delete(row.id);
        const length = answer.row.clippedFrom;
        if (length !== undefined) states.set(row.id, { kind: 'shortened', length });
        if (answer.row.shortened === true) states.set(row.id, { kind: 'limited' });
        this.#say(records, states);
      })
      .catch((reason: unknown) => {
        if (!this.#stopped && generation === this.#generation)
          this.#say(
            this.#view.records,
            new Map(this.#view.states).set(row.id, {
              kind: 'failed',
              reason: reason instanceof Error ? reason.message : String(reason),
            }),
          );
      });
  }
  cancel(id: string, owner?: symbol): void {
    const owners = this.#owners.get(id);
    owners?.delete(owner);
    if (owners !== undefined && owners.size > 0) return;
    this.#owners.delete(id);
    for (let index = this.#queue.length - 1; index >= 0; index--) {
      const task = this.#queue[index]!;
      if (task.row.id !== id) continue;
      this.#queue.splice(index, 1);
      this.#pending.delete(task.key);
      const states = new Map(this.#view.states);
      states.delete(id);
      this.#say(this.#view.records, states);
      task.done();
    }
  }
  start(): void {
    this.#stopped = false;
  }
  stop(): void {
    this.#stopped = true;
    this.#generation += 1;
    this.#pending.clear();
    this.#owners.clear();
    for (const task of this.#queue.splice(0)) task.done();
  }
}

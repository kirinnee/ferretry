import type { ObjectView } from '@ferretry/app';
import type { ReadPress } from '@ferretry/app/ui';
import type { ChatLogRow } from './conversation-rows.ts';
import { readConversationRows } from './conversation-rows.ts';

export interface ConversationPage {
  readonly rows: readonly ChatLogRow[];
  readonly next: string | null;
  readonly below: 'more' | 'start' | 'gone';
  readonly head: { readonly epoch: number; readonly seq: number } | null;
}
export interface ConversationQuery {
  readonly before?: string;
  readonly beforeId?: string;
}
interface HistoryDeps {
  readonly page: (query: ConversationQuery, press?: ReadPress) => Promise<ConversationPage>;
}
export interface ConversationHistoryView {
  readonly generation: number;
  readonly rows: readonly ChatLogRow[];
  readonly history: 'unavailable' | 'more' | 'start' | 'gone' | 'loading' | 'error';
  readonly error: string | null;
  readonly heldAt: number | undefined;
  readonly status: ObjectView['status'];
}

/** Join only on durable record ids, keeping the first place and the latest description. */
function join(...pages: readonly (readonly ChatLogRow[])[]): readonly ChatLogRow[] {
  const rows = new Map<string, ChatLogRow>();
  for (const page of pages) for (const row of page) rows.set(row.id, row);
  return [...rows.values()];
}

/** History lives beside the shared sync object, never in its cache or its resume version. */
export class ConversationHistory {
  readonly #listeners = new Set<() => void>();
  #view: ConversationHistoryView = {
    generation: 0,
    rows: [],
    history: 'unavailable',
    error: null,
    heldAt: undefined,
    status: 'loading',
  };
  #object: ObjectView | undefined;
  #generation = 0;
  #epoch: number | undefined;
  #cursor: ConversationQuery | undefined;
  #pending: Promise<void> | undefined;
  #recovery: Promise<void> | undefined;
  #stopped = false;

  constructor(private readonly deps: HistoryDeps) {}
  readonly get = (): ConversationHistoryView => this.#view;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
  #say(patch: Partial<ConversationHistoryView>): void {
    this.#view = { ...this.#view, ...patch };
    for (const listener of this.#listeners) listener();
  }
  #reset(): void {
    this.#generation += 1;
    this.#cursor = undefined;
    this.#pending = undefined;
    this.#recovery = undefined;
    this.#view = { ...this.#view, generation: this.#generation, rows: [], history: 'unavailable', error: null };
  }

  accept(object: ObjectView): void {
    if (this.#stopped || object === this.#object) return;
    const previous = this.#object;
    this.#object = object;
    if (
      previous !== undefined &&
      (previous.generation !== object.generation ||
        (object.version !== undefined && this.#epoch !== undefined && object.version.epoch !== this.#epoch))
    )
      this.#reset();
    this.#epoch = object.version?.epoch ?? this.#epoch;
    if (object.value === undefined || object.status === 'gone') {
      if (object.status === 'gone') this.#reset();
      this.#say({ status: object.status, heldAt: object.asOf });
      return;
    }
    if (
      object.value === previous?.value &&
      object.generation === previous.generation &&
      object.version?.epoch === previous.version?.epoch
    ) {
      this.#say({ status: object.status, heldAt: object.status === 'live' ? undefined : object.asOf });
      return;
    }
    const rows = readConversationRows(object.value);
    if (rows === undefined) {
      this.#say({ status: 'unreadable', error: 'Transcript: the conversation log could not be read.' });
      return;
    }
    const before = this.#view.rows;
    const incoming = new Set(rows.map(row => row.id));
    const overlap = before.findIndex(row => incoming.has(row.id));
    let joined: readonly ChatLogRow[];
    if (before.length === 0 || rows.length === 0) joined = rows;
    else if (overlap >= 0) joined = join(before.slice(0, overlap), rows);
    else {
      const gap: ChatLogRow = {
        id: `gap:reconnect:${object.version?.epoch}:${object.version?.seq}`,
        version: object.version ?? { epoch: 0, seq: 0 },
        kind: 'gap',
        reason: 'reconnect',
      };
      joined = join(before, [gap], rows);
      const first = rows[0];
      if (this.#recovery === undefined && first !== undefined) this.#recovery = this.#recover(before, first, gap);
    }
    const history = this.#view.history === 'unavailable' ? (object.more ? 'more' : 'start') : this.#view.history;
    this.#say({
      rows: joined,
      status: object.status,
      heldAt: object.status === 'live' ? undefined : object.asOf,
      history,
    });
  }

  async #recover(before: readonly ChatLogRow[], first: ChatLogRow, gap: ChatLogRow): Promise<void> {
    const generation = this.#generation;
    const old = new Set(before.map(row => row.id));
    let query: ConversationQuery = { beforeId: first.id };
    let bridge: readonly ChatLogRow[] = [];
    try {
      for (;;) {
        const page = await this.deps.page(query);
        if (this.#stopped || generation !== this.#generation) return;
        bridge = join(page.rows, bridge);
        if (page.rows.some(row => old.has(row.id))) {
          this.#say({
            rows: join(
              before,
              bridge,
              this.#view.rows.filter(row => row.id !== gap.id),
            ),
          });
          return;
        }
        if (page.below !== 'more' || page.next === null) return;
        if (query.before === page.next) throw new Error('The conversation page did not advance.');
        query = { before: page.next };
      }
    } catch (reason) {
      if (!this.#stopped && generation === this.#generation)
        this.#say({ error: `Transcript: ${reason instanceof Error ? reason.message : String(reason)}` });
    } finally {
      if (generation === this.#generation) this.#recovery = undefined;
    }
  }

  readonly loadOlder = (press?: ReadPress): Promise<void> => {
    if (this.#pending !== undefined) return this.#pending;
    if (this.#stopped || this.#view.history === 'start' || this.#view.history === 'gone') return Promise.resolve();
    const first = this.#view.rows[0];
    const query = this.#cursor ?? (first === undefined ? {} : { beforeId: first.id });
    const generation = this.#generation;
    this.#say({ history: 'loading', error: null });
    this.#pending = this.deps
      .page(query, press)
      .then(page => {
        if (this.#stopped || generation !== this.#generation) return;
        if (page.head !== null && this.#epoch !== undefined && page.head.epoch !== this.#epoch)
          throw new Error('The conversation log changed while older rows were loading.');
        this.#cursor = page.next === null ? undefined : { before: page.next };
        this.#say({ rows: join(page.rows, this.#view.rows), history: page.below, error: null });
      })
      .catch((reason: unknown) => {
        if (!this.#stopped && generation === this.#generation)
          this.#say({ history: 'error', error: reason instanceof Error ? reason.message : String(reason) });
      })
      .finally(() => {
        if (generation === this.#generation) this.#pending = undefined;
      });
    return this.#pending;
  };

  async reach(offset: number, identity: string): Promise<boolean> {
    for (;;) {
      if (this.#stopped) return false;
      if (this.#view.rows.some(row => row.source?.identity === identity && row.source.offset === offset)) return true;
      if (this.#view.history !== 'more' && this.#view.history !== 'loading') return false;
      const first = this.#view.rows[0]?.id;
      await this.loadOlder();
      if (this.#view.rows[0]?.id === first) return false;
    }
  }

  start(): void {
    this.#stopped = false;
  }
  stop(): void {
    this.#stopped = true;
    this.#generation += 1;
    this.#pending = undefined;
    this.#recovery = undefined;
  }
}

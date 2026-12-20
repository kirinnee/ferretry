import type { ObjectView } from '@ferretry/app';
import type { ReadPress } from '@ferretry/app/ui';
import type { ChatLogRow } from './conversation-rows.ts';
import { readConversationRows } from './conversation-rows.ts';
import { insertConversationPiece } from './conversation-pieces.ts';

export interface ConversationPage {
  readonly rows: readonly ChatLogRow[];
  readonly next: string | null;
  readonly below: 'more' | 'start' | 'gone';
  readonly head: { readonly epoch: number; readonly seq: number } | null;
}
export interface ConversationQuery {
  readonly before?: string;
  readonly beforeId?: string;
  readonly after?: string;
  readonly afterId?: string;
}
export interface ConversationAround extends ConversationPage {
  readonly hit: string;
  readonly first: string;
  readonly last: string;
  readonly above: 'more' | 'head';
}
interface HistoryDeps {
  readonly page: (query: ConversationQuery, press?: ReadPress) => Promise<ConversationPage>;
  readonly around?: (identity: string, offset: number) => Promise<ConversationAround>;
}
interface ConversationHoleState {
  readonly loading: boolean;
  readonly error?: string;
}
export interface ConversationHistoryView {
  readonly generation: number;
  readonly rows: readonly ChatLogRow[];
  readonly history: 'unavailable' | 'more' | 'start' | 'gone' | 'loading' | 'error';
  readonly error: string | null;
  readonly heldAt: number | undefined;
  readonly status: ObjectView['status'];
  readonly holes: ReadonlyMap<string, ConversationHoleState>;
}

interface Hole {
  query: ConversationQuery;
  readonly direction?: 'down';
  pending?: Promise<void>;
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
    holes: new Map(),
  };
  #object: ObjectView | undefined;
  #generation = 0;
  #epoch: number | undefined;
  #cursor: ConversationQuery | undefined;
  #pending: Promise<void> | undefined;
  readonly #holes = new Map<string, Hole>();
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
    this.#holes.clear();
    this.#view = {
      ...this.#view,
      generation: this.#generation,
      rows: [],
      holes: new Map(),
      history: 'unavailable',
      error: null,
    };
  }

  #insert(rows: readonly ChatLogRow[]): Pick<ConversationHistoryView, 'rows' | 'holes'> {
    const inserted = insertConversationPiece(this.#view.rows, new Set(this.#holes.keys()), rows);
    const holes = new Map<string, ConversationHoleState>();
    const next = new Map<string, Hole>();
    for (const gap of inserted.holes) {
      next.set(gap.row.id, this.#holes.get(gap.row.id) ?? { query: { afterId: gap.afterId }, direction: 'down' });
      holes.set(gap.row.id, this.#view.holes.get(gap.row.id) ?? { loading: false });
    }
    this.#holes.clear();
    for (const [id, hole] of next) this.#holes.set(id, hole);
    return { rows: inserted.rows, holes };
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
    const reconnected = previous?.status !== 'live' && object.status === 'live';
    if (reconnected) for (const id of this.#holes.keys()) void this.fillGap(id);
    if (object.value === undefined || object.status === 'gone') {
      if (object.status === 'gone') this.#reset();
      this.#say({ status: object.status, heldAt: this.#view.rows.length === 0 ? undefined : object.asOf });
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
    // By definition no incoming id occurs before the first overlap: that settled prefix is disjoint.
    else if (overlap >= 0) joined = overlap === 0 ? rows : [...before.slice(0, overlap), ...rows];
    else {
      const gap: ChatLogRow = {
        id: `gap:reconnect:${object.version?.epoch}:${object.version?.seq}`,
        version: object.version ?? { epoch: 0, seq: 0 },
        kind: 'gap',
        reason: 'reconnect',
      };
      joined = join(before, [gap], rows);
      const first = rows[0];
      if (first !== undefined) this.#holes.set(gap.id, { query: { beforeId: first.id } });
    }
    const history = this.#view.history === 'unavailable' ? (object.more ? 'more' : 'start') : this.#view.history;
    this.#say({
      rows: joined,
      status: object.status,
      heldAt: object.status === 'live' ? undefined : object.asOf,
      history,
    });
    for (const [id, hole] of this.#holes)
      if (!this.#view.holes.has(id) && hole.pending === undefined) void this.fillGap(id);
  }

  readonly fillGap = (id: string, press?: ReadPress): Promise<void> => {
    const hole = this.#holes.get(id);
    if (this.#stopped || hole === undefined) return Promise.resolve();
    if (hole.pending !== undefined) return hole.pending;
    this.#say({ holes: new Map(this.#view.holes).set(id, { loading: true }) });
    hole.pending = this.#recover(id, hole, press).finally(() => {
      hole.pending = undefined;
    });
    return hole.pending;
  };

  async #recover(id: string, hole: Hole, press?: ReadPress): Promise<void> {
    const generation = this.#generation;
    try {
      for (let count = 0; count < 10; count++) {
        const page = await this.deps.page(hole.query, press);
        if (this.#stopped || generation !== this.#generation) return;
        if (page.head !== null && this.#epoch !== undefined && page.head.epoch !== this.#epoch)
          throw new Error('The conversation log changed while the gap was loading.');
        const at = this.#view.rows.findIndex(row => row.id === id);
        if (at < 0) return;
        const left = this.#view.rows.slice(0, at);
        const incoming = new Set(page.rows.map(row => row.id));
        const right = this.#view.rows.slice(at + 1);
        const down = hole.direction === 'down';
        const overlap = (down ? right : left).findIndex(row => incoming.has(row.id));
        if (overlap >= 0) {
          this.#holes.delete(id);
          const holes = new Map(this.#view.holes);
          holes.delete(id);
          this.#say({
            rows: down ? join(left, page.rows, right.slice(overlap)) : join(left.slice(0, overlap), page.rows, right),
            holes,
          });
          return;
        }
        this.#say({
          rows: down
            ? join(left, page.rows, [this.#view.rows[at]!], right)
            : join(left, [this.#view.rows[at]!], page.rows, right),
        });
        if (page.below !== 'more' || page.next === null) return;
        if ((down ? hole.query.after : hole.query.before) === page.next)
          throw new Error('The conversation page did not advance.');
        hole.query = down ? { after: page.next } : { before: page.next };
      }
    } catch (reason) {
      if (!this.#stopped && generation === this.#generation)
        this.#say({
          holes: new Map(this.#view.holes).set(id, {
            loading: false,
            error: reason instanceof Error ? reason.message : String(reason),
          }),
        });
    } finally {
      if (generation === this.#generation && this.#holes.has(id))
        this.#say({ holes: new Map(this.#view.holes).set(id, { ...this.#view.holes.get(id), loading: false }) });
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
        const sameAnchor = this.#view.rows[0]?.id === first?.id;
        if (sameAnchor) this.#cursor = page.next === null ? undefined : { before: page.next };
        this.#say({
          ...this.#insert(page.rows),
          ...(sameAnchor ? { history: page.below } : {}),
          error: null,
          ...(this.#view.status === 'gone' ? { status: 'live' as const } : {}),
        });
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
    if (this.#stopped) return false;
    const matches = (row: ChatLogRow): boolean => row.source?.identity === identity && row.source.offset === offset;
    if (this.#view.rows.some(matches)) return true;
    if (this.deps.around === undefined) return false;
    const generation = this.#generation;
    const page = await this.deps.around(identity, offset);
    if (this.#stopped || generation !== this.#generation || !page.rows.some(matches)) return false;
    if (page.head !== null && this.#epoch !== undefined && page.head.epoch !== this.#epoch) return false;
    const before = this.#view.rows[0];
    const inserted = this.#insert(page.rows);
    const first = inserted.rows[0];
    const earlier =
      first !== undefined &&
      (before === undefined ||
        first.version.epoch < before.version.epoch ||
        (first.version.epoch === before.version.epoch && first.version.seq < before.version.seq));
    if (earlier) this.#cursor = { before: page.first };
    this.#say({ ...inserted, ...(earlier ? { history: page.below } : {}) });
    return true;
  }

  start(): void {
    this.#stopped = false;
  }
  stop(): void {
    this.#stopped = true;
    this.#generation += 1;
    this.#pending = undefined;
    for (const hole of this.#holes.values()) hole.pending = undefined;
  }
}

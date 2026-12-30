import {
  type AskFull,
  type AskId,
  AskIdSchema,
  AskNotFoundError,
  AskRefusedError,
} from '@ferretry/core-asks/contract/v2';
import {
  BACKS_KEPT,
  type StoredWait,
  type WaitFor,
  type Waits,
  WAITS_MAX,
  type WaitsFile,
  type WaitOffer,
} from '../../contract/index.ts';

/** What the one who knows says. `said` is a whole sentence without its capital: "pull request 41 was merged." */
export type WaitSeen =
  | { readonly seen: 'not-yet' }
  | { readonly seen: 'yes'; readonly said: string }
  /** It cannot happen any more: the item comes back at once and says so. */
  | { readonly seen: 'never'; readonly said: string };

export interface WaitSource {
  /** What can still happen of what an item names, in the order of the menu. */
  offers(names: { readonly ferret?: string; readonly tasks: readonly string[] }): Promise<readonly WaitOfferOf[]>;
  /** `undefined`: not its kind, or it cannot say now. Silence is never read as "yes" or "never". */
  look(on: WaitFor, since: string): Promise<WaitSeen | undefined>;
}
export type WaitOfferOf = WaitFor & Pick<WaitOffer, 'words' | 'short'>;

export interface WaitsStore {
  read(): Promise<WaitsFile>;
  update(change: (current: WaitsFile) => WaitsFile): Promise<void>;
}

export interface WaitsDeps {
  readonly store: WaitsStore;
  readonly sources: readonly WaitSource[];
  readonly show: (ask: AskId) => Promise<AskFull | undefined>;
  /** The owner's own "Bring back now", once per request id. */
  readonly bringBack: (ask: Pick<AskFull, 'id' | 'type'>, requestId: string) => Promise<void>;
  readonly now: () => string;
  readonly warn: (message: string) => void;
}

/** At most this many things stand in the menu: it stays one a person reads at a glance. */
const OFFERS_MAX = 3;
/** A row whose Later never came (it was refused, or its device never spoke again) goes after a day. */
const NEVER_SLEPT_MS = 86_400_000;

const sameRow = (left: StoredWait, right: StoredWait): boolean =>
  left.ask === right.ask && left.until === right.until && left.since === right.since;
const ms = (at: string): number => Date.parse(at);

/** Asleep until exactly the time of the row: put off again (also from a version that knows no waits) or brought back, the row says nothing. */
const sleepsWith = (ask: AskFull, row: StoredWait): boolean =>
  ask.snoozedUntil !== undefined && ms(ask.snoozedUntil) === ms(row.until);

export class ItemWaits {
  constructor(private readonly deps: WaitsDeps) {}

  /** What this item can wait for now. A source that fails offers nothing; a Request stops work, so it is put off to a time only. */
  async canWait(ref: string, tasks: readonly string[]): Promise<readonly WaitOfferOf[]> {
    const ask = await this.#ask(ref);
    if (ask.state !== 'open' || ask.request !== undefined || ask.type === 'notice' || ask.type === 'topic') return [];
    const names = {
      ...(ask.from === undefined ? {} : { ferret: ask.from }),
      tasks: [...new Set([...(ask.about.kind === 'task' ? [ask.about.ref] : []), ...tasks])],
    };
    const offers = await Promise.all(
      this.deps.sources.map(async source => await source.offers(names).catch(() => [] as readonly WaitOfferOf[])),
    );
    return offers.flat().slice(0, OFFERS_MAX);
  }

  /** Keeps what the item is about to wait for; its Later follows. Only what is offered for this very item is taken. */
  async put(ref: string, on: WaitFor, until: string, tasks: readonly string[]): Promise<void> {
    // BEFORE the look: what happens between the look and the write is then seen by the next one.
    const since = this.deps.now();
    if (ms(until) <= ms(since)) throw new AskRefusedError('the last time has passed: pick a later one', 'invalid');
    const offer = (await this.canWait(ref, tasks)).find(each => each.kind === on.kind && each.ref === on.ref);
    if (offer === undefined)
      throw new AskRefusedError('this item cannot wait for that any more: read it again, or pick a time', 'invalid');
    const ask = AskIdSchema.parse(ref);
    let full = false;
    await this.deps.store.update(current => {
      // A row the item sleeps with stays beside the new one: should the new Later be refused, the old wait still holds.
      const waits = current.waits.filter(row => row.ask !== ask || (row.slept === true && row.until !== until));
      full = waits.length >= WAITS_MAX;
      if (full) return current;
      const row = {
        ask,
        on: { kind: offer.kind, ref: offer.ref, words: offer.words, short: offer.short },
        until,
        since,
      } as StoredWait;
      return { waits: [...waits, row], backs: current.backs.filter(back => back.ask !== ask) };
    });
    if (full) throw new AskRefusedError(`${String(WAITS_MAX)} items wait for something already: pick a time`, 'full');
  }

  /** What stands in the lists and on the page. A row counts once its item was seen asleep with it, or while it is being read asleep now. */
  async list(): Promise<Waits> {
    const file = await this.deps.store.read();
    const waits: Waits['waits'] = [];
    for (const row of file.waits) {
      const ask = await this.deps.show(row.ask).catch(() => undefined);
      if (ask !== undefined && ask.state === 'open' && sleepsWith(ask, row))
        waits.push({ ask: row.ask, on: row.on, until: row.until });
    }
    return { waits, backs: file.backs };
  }

  /** One look at everything that waits (a job). A row that fails never keeps the others from being looked at, and is looked at again. */
  async look(): Promise<void> {
    const { waits } = await this.deps.store.read();
    for (const row of waits)
      try {
        const now = this.deps.now();
        const end = await this.#endOf(row, now);
        if (end === 'stay') continue;
        if (end === 'slept') {
          await this.#rewrite(row, { slept: true });
          continue;
        }
        if (end !== 'drop') {
          // The reason stands BEFORE the item is back: a page that reads again at that change finds it, and a stop in between is only looked at again.
          await this.deps.store.update(current => ({
            ...current,
            backs: [
              ...current.backs.filter(back => back.ask !== row.ask),
              { ask: row.ask, said: end.said, at: now as StoredWait['since'] },
            ].slice(-BACKS_KEPT),
          }));
          if (end.asleep !== undefined) await this.deps.bringBack(end.asleep, `agenda-wait:${row.ask}:${row.since}`);
        }
        await this.#rewrite(row, undefined);
      } catch (error) {
        this.deps.warn(`agenda: whether ${row.ask} may come back could not be looked up: ${String(error)}`);
      }
  }

  async #endOf(
    row: StoredWait,
    now: string,
  ): Promise<'stay' | 'slept' | 'drop' | { readonly said: string; readonly asleep?: AskFull }> {
    const ask = await this.deps.show(row.ask);
    if (ask === undefined || ask.state !== 'open') return 'drop';
    if (sleepsWith(ask, row)) {
      const seen = await this.#seen(row);
      if (seen === undefined || seen.seen === 'not-yet') return row.slept === true ? 'stay' : 'slept';
      return { said: `Back: ${seen.said}`, asleep: ask };
    }
    // Asks brought it back by its time: said only where it really slept with this row and nobody put it off again.
    if (row.slept === true) {
      if (ask.snoozedUntil !== undefined || ms(row.until) > ms(now)) return 'drop';
      const seen = await this.#seen(row);
      return { said: seen === undefined || seen.seen === 'not-yet' ? timeLine(row, seen) : `Back: ${seen.said}` };
    }
    return ms(now) - ms(row.since) > NEVER_SLEPT_MS || ms(row.until) <= ms(now) ? 'drop' : 'stay';
  }

  /** The row with a mark more, or (nothing given) no row any more. */
  async #rewrite(row: StoredWait, mark: { readonly slept: true } | undefined): Promise<void> {
    await this.deps.store.update(current => ({
      ...current,
      waits: current.waits.flatMap(each =>
        sameRow(each, row) ? (mark === undefined ? [] : [{ ...each, ...mark }]) : [each],
      ),
    }));
  }

  async #seen(row: StoredWait): Promise<WaitSeen | undefined> {
    for (const source of this.deps.sources) {
      const seen = await source.look({ kind: row.on.kind, ref: row.on.ref }, row.since).catch(() => undefined);
      if (seen !== undefined) return seen;
    }
    return undefined;
  }

  async #ask(ref: string): Promise<AskFull> {
    const id = AskIdSchema.safeParse(ref);
    const ask = id.success ? await this.deps.show(id.data) : undefined;
    if (ask === undefined) throw new AskNotFoundError(ref);
    return ask;
  }
}

const timeLine = (row: StoredWait, seen: WaitSeen | undefined): string =>
  seen === undefined
    ? `Back at its last time. It waited until ${row.on.words}; whether that has happened is not known.`
    : `Back at its last time. It waited until ${row.on.words}; that has not happened yet.`;

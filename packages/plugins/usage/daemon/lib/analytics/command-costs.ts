import {
  type CommandCost,
  CommandCostSchema,
  type CommandInsights,
  CommandInsightsSchema,
  mergeCommandCosts,
} from '../../../contract/index.ts';
import { COMMAND_COST_RULES_VERSION } from '../context/command-cost.ts';

/**
 * WHAT EACH KIND OF COMMAND COST, for a PERIOD (`GET /v1/usage/insights/commands`).
 *
 * The answer to one ferret is the Context fold's (`commandCostOf`); this is the same figure for every ended session of the
 * period, kept beside the analytics index so a period never reads a transcript. Three parts, each one rule:
 *  - the {@link CommandCostStore}: one stored answer per session, removed with its session;
 *  - the {@link CommandCostFiller}: reads a session ONCE, through the reader Context uses, in bounded bites that give way;
 *  - {@link commandInsightsOf}: adds the stored answers of the period with `mergeCommandCosts`, the one sum.
 *
 * NOTHING HERE IS CONTENT. A stored answer is counts, milliseconds, micro-dollars and the fixed words of the contract; the one
 * sentence it keeps (`partial.why`, a row's `why`) is Context's own, never text from a transcript.
 */

/** A session that was read, as the store keeps it. */
export interface CommandCostMarker {
  /** The {@link COMMAND_COST_RULES_VERSION} it was read under. */
  readonly rulesVersion: number;
  /** `counted`: an answer is stored. `unread`: its transcript could not be read; remembered so it is not tried every pass. */
  readonly state: 'counted' | 'unread';
  /** When the session was read (or given up on). */
  readonly readAt: string;
  /** Whether a request of it had no price when it was read. */
  readonly unpriced: boolean;
  /** The price list it was read under (a fingerprint); a session with an unpriced request is read again when that moves. */
  readonly pricedWith: string;
}

/** A session the index holds, as the filler needs to know it. */
export interface CommandCostSession {
  readonly id: string;
  readonly createdAt: string | null;
  readonly finishedAt: string;
}

/** What one read of a session produced, for the store to keep. */
export interface CommandCostEntry {
  readonly session: string;
  /** The session's `finishedAt` it was read for: a session that ends again is a different transcript. */
  readonly finishedAt: string;
  readonly readAt: string;
  readonly rulesVersion: number;
  /** The price list the read was made under. */
  readonly pricedWith: string;
  /** `undefined`: the transcript could not be read. */
  readonly cost: CommandCost | undefined;
}

/** The store of those answers. Removed with the session by the analytics store itself (forget, rebuild), never by a caller. */
export interface CommandCostStore {
  /** What was read of every session, light: no figures. */
  commandMarkers(): ReadonlyMap<string, CommandCostMarker>;
  /** The stored answers of these sessions made under `rulesVersion`; a session with none (or an unread one, or an older one) is absent. */
  commandCosts(sessions: readonly string[], rulesVersion: number): ReadonlyMap<string, CommandCost>;
  /** Every stored session, light, for choosing what to read. */
  commandSessions(): readonly CommandCostSession[];
  /** Replaces each named session's answer, all of them in one transaction. */
  writeCommandCosts(entries: readonly CommandCostEntry[]): void;
}

/**
 * One read of a session by the Context reader.
 *  - `whole`: read to the end; stored (the cost may itself say it is a floor).
 *  - `cut`: stopped at a LIMIT (bytes or time: never a reason to store an answer); NOT stored, continued on a later pass.
 *    `stalled` says no progress was made at all (the time ran out before the first page); `cost` is what was read so far.
 *  - `stuck`: stopped and cannot go on (a record too large, the memory share); stored as a floor that says so.
 *  - `unreadable`: no transcript this daemon can read; remembered as not counted.
 */
export type CommandCostRead =
  | { readonly kind: 'whole'; readonly cost: CommandCost }
  | { readonly kind: 'cut'; readonly stalled: boolean; readonly cost: CommandCost }
  | { readonly kind: 'stuck'; readonly cost: CommandCost }
  | { readonly kind: 'unreadable' };

export interface CommandCostSource {
  /**
   * Once at the start of a pass: what the pass reads under. `undefined` says it cannot (the price list could not be read): the
   * pass then reads nothing and marks nothing, instead of calling every session unreadable.
   */
  prepare?(): Promise<{ readonly pricing: string } | undefined>;
  read(session: string): Promise<CommandCostRead>;
}

/** Reads without progress after which a session is given up for now (remembered as not counted, tried again later). */
export const COMMAND_STALLED_TRIES = 5;
/** Bites after which a session that keeps making progress is stored as the floor of what was read (about 6 GB of transcript). */
export const COMMAND_MAX_BITES = 200;

/** Said of a session that could not be read to its end and cannot be: every figure of it is a floor. */
export const STUCK_SENTENCE = 'Figures are a floor: a transcript could not be read to its end.';

/** How long a session whose transcript could not be read is left alone, in ms. A session that ends again is read at once. */
export const COMMAND_UNREAD_RETRY_MS = 6 * 60 * 60_000;
/** A session that ended this recently is read as soon as it is ingested, whatever its age. */
const COMMAND_FRESH_MS = 24 * 60 * 60_000;
/** Older sessions are filled in only when they started within this many days. */
export const COMMAND_BACKFILL_DAYS = 30;

interface CommandCostFillLimits {
  /** Sessions that just ended, read per pass. */
  readonly fresh: number;
  /** Older sessions of the backfill window, read per pass and only when nothing else is due. */
  readonly backfill: number;
  /** A pass stops starting reads once it has held this many ms in all. */
  readonly passMs: number;
}

const COMMAND_FILL_LIMITS: CommandCostFillLimits = { fresh: 8, backfill: 8, passMs: 1_000 };

export interface CommandCostFillParts {
  readonly store: CommandCostStore;
  readonly source: CommandCostSource;
  readonly clock: { nowMs(): number };
  /** Gives the event loop a turn. Awaited between two reads and before the first. */
  readonly yieldToLoop: () => Promise<void>;
  /** Whether somebody is looking at a Context or Time page right now: the pass then stops and waits for the next. */
  readonly viewing?: () => boolean;
  readonly limits?: CommandCostFillLimits;
  /** What the sessions stored now are read under; defaults to {@link COMMAND_COST_RULES_VERSION}. */
  readonly rulesVersion?: number;
}

/** What one pass did. Every number is a count of sessions. */
export interface CommandCostFillSummary {
  readonly counted: number;
  readonly cut: number;
  readonly unread: number;
  /** Sessions still due after this pass (fresh, and those of the backfill window): a caller asks again soon while it is above 0. */
  readonly due: number;
  /** The pass stopped early: a page was being looked at, its time was up, or a large session has to be read on first. */
  readonly gaveWay: boolean;
}

/**
 * Reads the sessions the index holds that have no stored answer.
 *
 * WHEN. A session that ENDED in the last day is read as soon as a pass comes (it is the one somebody will ask about). Older
 * sessions of the last {@link COMMAND_BACKFILL_DAYS} days are filled newest first, a few per pass, and only when nothing fresh
 * is due and the analytics ingestion itself is idle (`idle`). Sessions older than that are never read: they are `notCounted`.
 *
 * HOW. One session at a time, through the reader Context uses (its limits and its cache), yielding to the event loop before every
 * read. A read the reader stopped at a limit is not stored as if it were whole: the reader's cache keeps what it folded, so the
 * next pass continues. A transcript that cannot be read is stored as `unread` and left alone for {@link COMMAND_UNREAD_RETRY_MS}.
 */
export class CommandCostFiller {
  /** Per session still being read: bites so far, and bites in a row that moved nothing. Dropped when the session is stored. */
  readonly #tries = new Map<string, { bites: number; stalled: number }>();

  constructor(private readonly parts: CommandCostFillParts) {}

  /** One transaction for the batch; when the store refuses it, each session on its own, so one bad row holds back none of the rest. */
  #write(entries: readonly CommandCostEntry[]): readonly CommandCostEntry[] {
    try {
      this.parts.store.writeCommandCosts(entries);
      return entries;
    } catch (error) {
      const written: CommandCostEntry[] = [];
      for (const entry of entries) {
        try {
          this.parts.store.writeCommandCosts([entry]);
          written.push(entry);
        } catch {
          // This one stays unwritten and is read again; the others are kept.
        }
      }
      // A store that refuses everything is broken, not one bad row: the job sees it (and paces itself) instead of re-reading every 20 s.
      if (written.length === 0) throw error;
      return written;
    }
  }

  async pass(options: { readonly idle: boolean }): Promise<CommandCostFillSummary> {
    const { store, source, clock } = this.parts;
    const limits = this.parts.limits ?? COMMAND_FILL_LIMITS;
    const started = clock.nowMs();
    const rulesVersion = this.parts.rulesVersion ?? COMMAND_COST_RULES_VERSION;
    const prepared = source.prepare === undefined ? { pricing: '' } : await source.prepare();
    if (prepared === undefined) return { counted: 0, cut: 0, unread: 0, due: 0, gaveWay: true };
    const markers = store.commandMarkers();
    const stale = (session: CommandCostSession): boolean => {
      const marker = markers.get(session.id);
      return marker !== undefined && marker.rulesVersion < rulesVersion;
    };
    const due = store.commandSessions().filter(session => {
      const marker = markers.get(session.id);
      if (marker === undefined || marker.rulesVersion < rulesVersion) return true;
      // A price that was missing may have been added: the figure is read again when the price list moved.
      if (marker.state === 'counted') return marker.unpriced && marker.pricedWith !== prepared.pricing;
      return started - Date.parse(marker.readAt) >= COMMAND_UNREAD_RETRY_MS;
    });
    const isFresh = (session: CommandCostSession): boolean =>
      started - Date.parse(session.finishedAt) < COMMAND_FRESH_MS;
    const fresh = due.filter(isFresh);
    const backfillSince = started - COMMAND_BACKFILL_DAYS * 24 * 60 * 60_000;
    const old = due
      // Newly seen sessions of the last 30 days, and any session stored under older rules, whatever its age: a figure made by a
      // rule that was since fixed must not stay for the months the window no longer reaches.
      .filter(
        session =>
          !isFresh(session) &&
          (stale(session) || (session.createdAt !== null && Date.parse(session.createdAt) >= backfillSince)),
      )
      .sort((left, right) => Date.parse(right.createdAt ?? '') - Date.parse(left.createdAt ?? ''));
    const take = [
      ...fresh.slice(0, limits.fresh),
      ...(fresh.length === 0 && options.idle ? old.slice(0, limits.backfill) : []),
    ];
    const entries: CommandCostEntry[] = [];
    let cut = 0;
    let gaveWay = false;
    for (const session of take) {
      if (this.parts.viewing?.() === true || clock.nowMs() - started >= limits.passMs) {
        gaveWay = true;
        break;
      }
      await this.parts.yieldToLoop();
      const read = await source.read(session.id).catch((): CommandCostRead => ({ kind: 'unreadable' }));
      const base = {
        session: session.id,
        finishedAt: session.finishedAt,
        readAt: new Date(clock.nowMs()).toISOString(),
        rulesVersion,
        pricedWith: prepared.pricing,
      };
      if (read.kind === 'cut') {
        // Time and bytes are limits, never an answer: read on next pass. But not for ever.
        const tries = this.#tries.get(session.id) ?? { bites: 0, stalled: 0 };
        tries.bites += 1;
        tries.stalled = read.stalled ? tries.stalled + 1 : 0;
        if (tries.stalled >= COMMAND_STALLED_TRIES) entries.push({ ...base, cost: undefined });
        else if (tries.bites >= COMMAND_MAX_BITES) entries.push({ ...base, cost: withFloor(read.cost) });
        else {
          this.#tries.set(session.id, tries);
          cut += 1;
          // The reader keeps only a few folds: a second large session begun now would push this one's progress out, and a few of
          // them would take turns starting from zero. So the one that moved is read on alone, first thing in the next pass.
          if (!read.stalled) {
            gaveWay = true;
            break;
          }
          continue;
        }
        this.#tries.delete(session.id);
        continue;
      }
      this.#tries.delete(session.id);
      if (read.kind === 'unreadable') entries.push({ ...base, cost: undefined });
      else entries.push({ ...base, cost: read.kind === 'stuck' ? withFloor(read.cost) : read.cost });
    }
    // A cost the contract does not accept is not stored as one: it is remembered as not counted, so it cannot fail a batch.
    const checked = entries.map(entry =>
      entry.cost === undefined || CommandCostSchema.safeParse(entry.cost).success
        ? entry
        : { ...entry, cost: undefined },
    );
    const written = checked.length > 0 ? this.#write(checked) : [];
    const counted = written.filter(entry => entry.cost !== undefined).length;
    const unread = written.length - counted;
    const left = fresh.length + (fresh.length === 0 && options.idle ? old.length : 0) - counted - unread;
    return { counted, cut, unread, due: Math.max(0, left), gaveWay };
  }
}

/** A cost that must say it is a floor: its own reason stays when it has one. */
const withFloor = (cost: CommandCost): CommandCost =>
  cost.partial === null ? { ...cost, partial: { why: STUCK_SENTENCE } } : cost;

/**
 * The period's answer: every session in `sessions` (the ones the overview counts for these days, narrowed to what the caller
 * may read) with its stored answer added by `mergeCommandCosts`. `notCounted` is the sessions of the period without one.
 */
export function commandInsightsOf(
  window: { readonly from: string; readonly to: string },
  sessions: readonly string[],
  store: Pick<CommandCostStore, 'commandCosts'>,
  rulesVersion: number = COMMAND_COST_RULES_VERSION,
): CommandInsights {
  const costs = store.commandCosts(sessions, rulesVersion);
  const counted = sessions.filter(id => costs.has(id));
  return CommandInsightsSchema.parse({
    v: 1,
    from: window.from,
    to: window.to,
    cost: mergeCommandCosts(counted.map(id => costs.get(id)!)),
    sessions: { counted: counted.length, notCounted: sessions.length - counted.length },
  });
}

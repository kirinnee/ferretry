/**
 * What this machine's ferrets on a login cost in a period (docs/budgets.md) — the number a budget is judged against.
 *
 * ONE COUNT. The meter adds up the cost cells Context's fold already keeps (`FerretFold.windows`: one cell per 15 minutes, login
 * and model, with the calls that had no price), through the same background reader the Context view and the live cost use. So a
 * budget, Context and the live cost show ONE number, and a request is counted by the one rule that counts it everywhere: once
 * per request (Claude repeats a request's usage on every line it writes; Codex states many requests in a turn), each priced at
 * the rate in force when it ran. It books a request to the day it was MADE, so a lead that runs for three days counts against
 * each day. Nothing is persisted: the fold is read again after a restart.
 *
 * WHEN IT IS NOT SURE. A login's amount reads PARTIAL ("at least", never quietly whole) when a ferret on it has not been read
 * yet or could not be, was read only in part, lost cells to the cell cap inside the period, holds calls whose login is not
 * known, or when the period reaches back past what a fold remembers (a daylight-saving week is 169 hours, the fold keeps 7
 * days). A request with no price counts as unpriced, never as $0. A partial amount already past a limit still acts on it.
 *
 * WHAT IT DOES NOT. Requests on the same login from another machine, or from outside Ferretry; and a ferret that was never
 * read before it was archived.
 *
 * Amounts are kept as the folds' own 15-minute cells: every zone's offset is a whole number of quarter hours, so a day or a
 * week in any zone starts on a cell edge and is an exact run of them.
 */
import { WINDOW_SPAN_MS, windowFloor } from '../context/fold-state.ts';
import { cellOf } from '../context/rolling.ts';
import type { SessionWindows } from '../context/session-spend.ts';

/** One ferret the meter may read: the login it runs on, or `null` when it names none. */
export interface MeteredFerret {
  readonly id: string;
  readonly login: string | null;
}

/** What the background reader holds for one ferret now: nothing yet, a floor, or the whole of it. */
export type MeterRead =
  | { readonly status: 'unread' }
  | { readonly status: 'partial' | 'read'; readonly cells: SessionWindows };

export interface SpendMeterPorts {
  /** Every ferret that may have run since `sinceMs`: running, or changed since then. */
  ferrets(sinceMs: number): Promise<readonly MeteredFerret[]>;
  /**
   * What the reader holds for these ferrets, and asks it to read the ones it lacks or that may have grown. Memory only: it
   * returns at once (the background reader reads the transcripts, bounded). A ferret it could not read, or has not yet, is
   * `unread`.
   */
  read(ferrets: readonly string[]): Promise<ReadonlyMap<string, MeterRead>>;
}

/** What the ferrets on some logins cost in a span. */
export interface MeteredSpend {
  readonly usdMicros: number;
  /** Requests in the span with no price: the amount is then at least what it says. */
  readonly unpriced: number;
  /** Every request the span holds, priced or not: what `unpriced` is a part of. */
  readonly requests: number;
  /** A ferret on these logins is not fully counted (not read yet, read in part, or cells lost), so the amount may be low. */
  readonly partial: boolean;
}

/**
 * One ferret being tracked: its login, and what the reader held for it at the last refresh. A ferret the reader cannot give
 * this time keeps the cells it last gave (`kept`), so a failed read lowers nothing: the login reads partial instead.
 */
interface FerretTrack {
  login: string | null;
  read: MeterRead;
  kept?: SessionWindows;
}

export class SpendMeter {
  #tracks = new Map<string, FerretTrack>();
  #nowMs = 0;
  #measured = false;

  constructor(private readonly ports: SpendMeterPorts) {}

  /** Whether one refresh has finished since the meter was made: before it, every amount reads low. */
  get measured(): boolean {
    return this.#measured;
  }

  /**
   * Take what the reader holds for the ferrets that ran since `sinceMs`, and ask it for what is missing. A ferret the reader
   * could not be asked about counts as `unread`, so the login reads partial and never quietly whole.
   */
  async refresh(sinceMs: number, nowMs: number): Promise<void> {
    const ferrets = await this.ports.ferrets(sinceMs);
    const reads = await this.ports.read(ferrets.map(ferret => ferret.id)).catch(() => new Map<string, MeterRead>());
    const before = this.#tracks;
    this.#tracks = new Map(
      ferrets.map(ferret => {
        const read: MeterRead = reads.get(ferret.id) ?? { status: 'unread' };
        const old = before.get(ferret.id);
        const last = old === undefined || old.read.status === 'unread' ? old?.kept : old.read.cells;
        const kept = read.status === 'unread' ? last : undefined;
        return [ferret.id, { login: ferret.login, read, ...(kept === undefined ? {} : { kept }) }];
      }),
    );
    this.#nowMs = nowMs;
    this.#measured = true;
  }

  /** What the ferrets on `logins` cost in `[startMs, endMs)`. */
  spent(logins: ReadonlySet<string>, startMs: number, endMs: number): MeteredSpend {
    let usdMicros = 0;
    let unpriced = 0;
    let requests = 0;
    let partial = startMs < windowFloor(this.#nowMs, WINDOW_SPAN_MS);
    for (const track of this.#tracks.values()) {
      const onLogin = track.login !== null && logins.has(track.login);
      const cells = track.read.status === 'unread' ? track.kept : track.read.cells;
      if (track.read.status === 'unread' && onLogin) partial = true;
      if (cells === undefined) continue;
      const { windows, evictedThrough } = cells;
      // Cells the cap dropped reached back to this bucket: what the period lost may be on a login that counts.
      const lostCells = evictedThrough !== undefined && evictedThrough >= startMs;
      if (onLogin && (track.read.status === 'partial' || lostCells)) partial = true;
      for (const [key, cell] of Object.entries(windows)) {
        const { bucket, login } = cellOf(key);
        if (bucket < startMs || bucket >= endMs) continue;
        // A call whose login could not be read is not guessed onto one: the ferret's own login is the one it may hurt.
        if (login === '' && onLogin) partial = true;
        if (!logins.has(login)) continue;
        usdMicros += cell.micros;
        requests += cell.calls;
        unpriced += cell.unpricedCalls;
      }
    }
    return { usdMicros, unpriced, requests, partial };
  }
}

import type { BackgroundReport } from '../../../contract/index.ts';
import type { LastTurnWord } from './background.ts';
import type { TurnEnd } from './judge.ts';

/** How many turn ends of one launch are remembered: the judge reads the last and, after a delivery, the first two after it. */
const KEPT_ENDS = 8;

/**
 * How late the registry's `working` can be written, in milliseconds: the turn watch looks every 2 s and stamps the instant it
 * LOOKED. A `working` stamped within this long after a turn's end is that same turn's own lag (a short answer turn) and not a
 * later turn; one stamped later counts. A begin the harness reported itself, and a message typed, are exact and never wait.
 */
const REGISTRY_BEGIN_LAG_MS = 3_000;

interface Row {
  launch: number;
  ends: { atMs: number; background?: BackgroundReport }[];
  /** The latest begin the harness reported itself (a prompt submitted): exact. */
  beganAtMs: number | undefined;
  /** When the registry's `working` was stamped: late by up to {@link REGISTRY_BEGIN_LAG_MS}. */
  workingAtMs: number | undefined;
}

/**
 * WHAT THE DAEMON HAS SEEN OF A FERRET'S TURNS, AND WHO WAITS, IN MEMORY ONLY. A restart forgets all of it: with no turn end
 * seen there is no "over" and no word of what runs in the background, so nobody is asked until the next end of a turn, and
 * the next poll of a wait renews its lease. The ends are the Stop reports of ONE launch: a new launch starts a new row.
 */
export class TurnLedger {
  readonly #rows = new Map<string, Row>();
  readonly #leases = new Map<string, number>();

  #row(ferret: string, launch: number): Row {
    const held = this.#rows.get(ferret);
    if (held !== undefined && held.launch === launch) return held;
    const fresh: Row = { launch, ends: [], beganAtMs: undefined, workingAtMs: undefined };
    this.#rows.set(ferret, fresh);
    return fresh;
  }

  /** A turn of this launch ended (the harness's Stop report), with the background word it carried. */
  ended(ferret: string, launch: number, atMs: number, background?: BackgroundReport): void {
    const row = this.#row(ferret, launch);
    row.ends.push({ atMs, ...(background === undefined ? {} : { background }) });
    if (row.ends.length > KEPT_ENDS) row.ends.shift();
  }

  /** The harness itself reported that a turn began (a prompt was submitted): exact, and it makes the last background word old. */
  began(ferret: string, launch: number, atMs: number): void {
    const row = this.#row(ferret, launch);
    row.beganAtMs = Math.max(row.beganAtMs ?? atMs, atMs);
  }

  /** The registry says the ferret is `working` since `atMs` (its stamp, which lags the turn's real begin). */
  working(ferret: string, launch: number, atMs: number): void {
    const row = this.#row(ferret, launch);
    row.workingAtMs = Math.max(row.workingAtMs ?? atMs, atMs);
  }

  /** The turn ends of this launch, oldest first; none when the launch is not the one remembered. */
  endsOf(ferret: string, launch: number): readonly TurnEnd[] {
    const held = this.#rows.get(ferret);
    return held !== undefined && held.launch === launch
      ? held.ends.map(end => ({ atMs: end.atMs, some: end.background === 'some' }))
      : [];
  }

  /** What the last end of this launch said, with the latest sign of a later turn; `undefined` when no end was seen. */
  lastWord(ferret: string, launch: number): LastTurnWord | undefined {
    const held = this.#rows.get(ferret);
    const last = held !== undefined && held.launch === launch ? held.ends.at(-1) : undefined;
    if (held === undefined || last === undefined) return undefined;
    // A registry-only begin counts as a LATER turn only when it was stamped more than the lag after the end.
    const registry =
      held.workingAtMs !== undefined && held.workingAtMs > last.atMs + REGISTRY_BEGIN_LAG_MS
        ? held.workingAtMs
        : undefined;
    const laterTurn =
      held.beganAtMs === undefined
        ? registry
        : registry === undefined
          ? held.beganAtMs
          : Math.max(held.beganAtMs, registry);
    return {
      endedAtMs: last.atMs,
      ...(last.background === undefined ? {} : { background: last.background }),
      ...(laterTurn === undefined ? {} : { beganAtMs: laterTurn }),
    };
  }

  /** Every ferret something is held of. */
  known(): readonly string[] {
    return [...new Set([...this.#rows.keys(), ...this.#leases.keys()])];
  }

  /** Forgets all of one ferret: it was stopped or is gone. */
  forget(ferret: string): void {
    this.#rows.delete(ferret);
    this.#leases.delete(ferret);
  }

  /** Somebody waits for `ferret` until `nowMs + forMs`; a shorter ask never shortens a longer lease. */
  lease(ferret: string, nowMs: number, forMs: number): void {
    this.#leases.set(ferret, Math.max(this.#leases.get(ferret) ?? 0, nowMs + forMs));
  }

  /** Whether somebody waits right now; an ended lease is dropped. */
  leased(ferret: string, nowMs: number): boolean {
    const until = this.#leases.get(ferret);
    if (until === undefined) return false;
    if (until > nowMs) return true;
    this.#leases.delete(ferret);
    return false;
  }
}

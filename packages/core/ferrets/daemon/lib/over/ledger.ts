import type { BackgroundReport } from '../../../contract/index.ts';
import type { LastTurnWord } from './background.ts';
import type { TurnEnd } from './judge.ts';

/** How many turn ends of one launch are remembered: a claim looks at two, so more is never read. */
const KEPT_ENDS = 4;

interface Row {
  launch: number;
  ends: { atMs: number; background?: BackgroundReport }[];
  beganAtMs: number | undefined;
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
    const fresh: Row = { launch, ends: [], beganAtMs: undefined };
    this.#rows.set(ferret, fresh);
    return fresh;
  }

  /** A turn of this launch ended (the harness's Stop report), with the background word it carried. */
  ended(ferret: string, launch: number, atMs: number, background?: BackgroundReport): void {
    const row = this.#row(ferret, launch);
    row.ends.push({ atMs, ...(background === undefined ? {} : { background }) });
    if (row.ends.length > KEPT_ENDS) row.ends.shift();
  }

  /** A sign that a turn began (a prompt was submitted, the registry went `working`): it makes the last background word old. */
  began(ferret: string, launch: number, atMs: number): void {
    const row = this.#row(ferret, launch);
    row.beganAtMs = Math.max(row.beganAtMs ?? atMs, atMs);
  }

  /** The turn ends of this launch, oldest first; none when the launch is not the one remembered. */
  endsOf(ferret: string, launch: number): readonly TurnEnd[] {
    const held = this.#rows.get(ferret);
    return held !== undefined && held.launch === launch ? held.ends.map(end => ({ atMs: end.atMs })) : [];
  }

  /** What the last end of this launch said, with the latest sign of a later turn; `undefined` when no end was seen. */
  lastWord(ferret: string, launch: number): LastTurnWord | undefined {
    const held = this.#rows.get(ferret);
    const last = held !== undefined && held.launch === launch ? held.ends.at(-1) : undefined;
    if (held === undefined || last === undefined) return undefined;
    return {
      endedAtMs: last.atMs,
      ...(last.background === undefined ? {} : { background: last.background }),
      ...(held.beganAtMs === undefined ? {} : { beganAtMs: held.beganAtMs }),
    };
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

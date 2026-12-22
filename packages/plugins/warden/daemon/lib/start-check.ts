/**
 * THE STARTED CHECK (Warden piece 24, lifecycle › "Slow start"): a ferret that stays `starting` far past a normal start is
 * reported to its lead, once.
 *
 * WHAT IS READ. Ferrets says each live ferret's state and the instant it entered it (`stateAt`); a ferret still `starting`
 * {@link START_SLOW_MS} after that instant has not become ready. Ferrets writes no per-step start timings today (its
 * `harnessStartupMs` / `harnessNotReadyAfterMs` are never filled), so the check names no step: it says how long the start
 * has taken, and the lead can look at the pane.
 *
 * WHAT IT DOES. Tells the lead once per start (`starting:<id>@<stateAt>`: a new start is a new key, and the lead teller keeps
 * one message per ferret and key even across a restart). It asks the owner nothing: the lead teller's own quiet notice is
 * the fallback only when nobody leads the ferret.
 *
 * WHAT IT NEVER DOES, each a refusal with its own test:
 *
 * - act on a ferret: nothing is stopped, restarted or relaunched. A start that is only slow would run twice; the lead
 *   decides (it holds `fy stop`);
 * - say anything while the Warden is off, or when the ferret list cannot be read (nothing is proved);
 * - say anything about a ferret that stopped being `starting`, or started over, between the look and the message (a fresh
 *   read asks again right before it tells);
 * - say it twice for one start.
 *
 * Memory only: a daemon restart forgets what was told this life, and the lead teller's per-key ledger keeps it to one.
 */

import type { LeadOutcome, LeadRequest } from './lead-teller.ts';

/** How long a start may take before its lead is told: about twice the longest start seen in the field (2 min). */
export const START_SLOW_MS = 5 * 60_000;

/** How often the check looks. */
export const START_TICK_MS = 60_000;

/** A ferret that is `starting`, and since when. */
export interface StartingFerret {
  readonly id: string;
  readonly name: string;
  /** The instant the ferret entered `starting`. */
  readonly stateAt: string;
}

export interface StartCheckPorts {
  /** Whether the Warden is on. */
  readonly enabled: () => Promise<boolean>;
  /** Every live ferret that is `starting`; `undefined` when the list cannot be read. */
  readonly starting: () => Promise<readonly StartingFerret[] | undefined>;
  /** A fresh read of one ferret: is it still `starting` since this instant? `false` for anything else, unreadable included. */
  readonly stillStarting: (id: string, stateAt: string) => Promise<boolean>;
  readonly lead: (request: LeadRequest) => Promise<LeadOutcome>;
  readonly journal: { readonly record: (type: string, data: Record<string, unknown>) => void };
  readonly nowMs: () => number;
}

/**
 * Whether a ferret is slow to start on its own account: `starting` and not waiting. A ferret `starting` WITH a wait is in the
 * machine's start line (`docs/ferret-limits.md`): it has not begun to start, so its lead is never told to stop and restart it
 * (that would lose its place in the line).
 */
export const startsOnItsOwn = (ferret: { readonly state: string; readonly waiting?: unknown }): boolean =>
  ferret.state === 'starting' && ferret.waiting === undefined;

export const startCauseKey = (ferret: StartingFerret): string => `starting:${ferret.id}@${ferret.stateAt}`;

export class WardenStartCheck {
  /** The starts already told this life, so a minute's look does not ask the teller again. */
  private readonly told = new Set<string>();

  constructor(private readonly ports: StartCheckPorts) {}

  /** One look: tell the lead of every start that has run past its time, once. */
  async look(): Promise<void> {
    if (!(await this.ports.enabled())) return;
    const found = await this.ports.starting();
    if (found === undefined) return;
    const live = new Set(found.map(startCauseKey));
    for (const key of this.told) if (!live.has(key)) this.told.delete(key);
    const now = this.ports.nowMs();
    for (const ferret of found) {
      const key = startCauseKey(ferret);
      const since = Date.parse(ferret.stateAt);
      if (this.told.has(key) || !Number.isFinite(since) || now - since < START_SLOW_MS) continue;
      // Asked again right before the message: a ferret that became ready, or started over, is not a slow start.
      if (!(await this.ports.stillStarting(ferret.id, ferret.stateAt))) continue;
      const minutes = Math.floor((now - since) / 60_000);
      const outcome = await this.ports.lead({
        sessionId: ferret.id,
        causeKey: key,
        cause: { kind: 'slow_start', startingMin: minutes, asOf: new Date(now).toISOString() },
        // Read again when the report is DELIVERED (a sweep or a retry later), not only now: a ferret that became ready meanwhile is dropped.
        still: { ferret: ferret.id, stateAt: ferret.stateAt },
      });
      // 'unsent' stored nothing (a read or the masking failed once): the next look asks again.
      if (outcome !== 'unsent') this.told.add(key);
      this.ports.journal.record('fleet.warden_slow_start', { sessionId: ferret.id, minutes, told: outcome });
    }
  }
}

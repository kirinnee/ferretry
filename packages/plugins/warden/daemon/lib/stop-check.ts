/**
 * THE STOP CHECK (Warden piece 32, lifecycle › "Stop needs two tries"): after a stop, Warden checks each ferret the stop
 * covered really ended, and stops a survivor ONCE more.
 *
 * WHAT IS WATCHED. Ferrets says `ferret.stopping` for every ferret a stop is attempted on, before anything in it can
 * fail, whoever asked (the owner, a lead, a plugin, the Warden) and whether it came alone or as a lead's whole tree.
 * That is the set "the stop covered": a ferret no stop was attempted on is never in it.
 *
 * A SURVIVOR is a ferret that is STILL LIVE (`starting`, `working` or `idle`) {@link STOP_CHECK_GRACE_MS} after its stop
 * was attempted. A stop settles the ferret `stopped` only after its harness has been stopped, so a ferret that ignored the
 * stop (or whose stop threw) is exactly one the registry still shows live.
 *
 * WHAT IT NEVER DOES, each a refusal with its own test:
 *
 * - touch a ferret that ended (nothing to do) or whose state could not be read (nothing is proved);
 * - touch a ferret that LAUNCHED again after its stop (a newer launch is a new life, not a survivor);
 * - touch a ferret whose screen a person holds (the owner's, however the stop came): the lead hears of it once instead;
 * - act while the Warden is off or the owner has not let it stop alone by rule (`mayActAlone.kill`, the one the stuck
 *   ladder's own stop sits on: this finishes a stop somebody else asked for, so it is a rule, never a verdict);
 * - try a THIRD time: one watch is one check, and the stop the check makes is never watched itself.
 *
 * THE CAUSE. The second stop goes through the same Ferrets stop as every Warden stop, so its cause line names the Warden
 * and says why. It can never weaken an earlier stop: an OWNER's stop is held by Ferrets in its own document, which no
 * later line (the Warden's included) moves, and the check never starts or resumes anything.
 *
 * Memory only. A daemon restart forgets the watches, which is safe: nothing is acted on that was not seen this life.
 */

import type { LeadRequest, LeadOutcome } from './lead-teller.ts';

/** How long a ferret has to end after its stop was attempted. A normal stop settles within a few seconds. */
export const STOP_CHECK_GRACE_MS = 30_000;

/** The reason the second stop is recorded with. */
export const STOP_CHECK_REASON = 'still running after its stop';

/** The most stops watched at once; the oldest is forgotten past it (a watch is only ever a reason to look). */
const MAX_WATCHES = 200;

/** What a ferret is, read once: still live, ended, or not readable. */
export type StopCheckLook = 'live' | 'ended' | 'unknown';

export interface StopCheckPorts {
  /** Whether the Warden is on and the owner lets it stop by rule (`mayActAlone.kill`). A throw reads as no. */
  allowed(): Promise<boolean>;
  /** The ferret's state in the registry, read fresh. */
  look(ferret: string): Promise<StopCheckLook>;
  /** Whether a launch of the ferret was announced after `ms`. */
  launchedSince(ferret: string, ms: number): boolean;
  /** Why a person's hands are on the ferret (so it must not be stopped), or `undefined`. A check that cannot be made answers a reason. */
  held(ferret: string): Promise<string | undefined>;
  /** The Warden's stop through Ferrets, recorded as a Warden act. */
  stop(ferret: string, reason: string): Promise<void>;
  /** Tell the lead (or the owner's quiet notice): once per cause key. */
  lead(request: LeadRequest): Promise<LeadOutcome>;
  journal: { record(type: string, data: Readonly<Record<string, unknown>>): void };
  nowMs(): number;
}

export class WardenStopCheck {
  /** Ferret → when a stop was last attempted on it. */
  private readonly watches = new Map<string, number>();
  /** Ferrets the check itself is stopping right now: their `ferret.stopping` is ours, never a new watch. */
  private readonly own = new Set<string>();

  constructor(private readonly ports: StopCheckPorts) {}

  /** `ferret.stopping`: a stop of this ferret is being attempted, by anyone but this check. */
  stopping(ferret: string): void {
    if (this.own.has(ferret)) return;
    this.watches.delete(ferret);
    this.watches.set(ferret, this.ports.nowMs());
    for (const oldest of this.watches.keys()) {
      if (this.watches.size <= MAX_WATCHES) break;
      this.watches.delete(oldest);
    }
  }

  /** A launch of the ferret: whatever stop was watched is over, the ferret is a new life. */
  launched(ferret: string): void {
    this.watches.delete(ferret);
  }

  /** How many stops are being watched. */
  get watching(): number {
    return this.watches.size;
  }

  /** Check every stop whose grace has run out, once each. Total: nothing here throws. */
  async check(): Promise<void> {
    const now = this.ports.nowMs();
    const due = [...this.watches].filter(([, at]) => now - at >= STOP_CHECK_GRACE_MS);
    for (const [ferret, at] of due) {
      // A stop attempted again meanwhile is a later watch with its own grace; this one is spent either way.
      if (this.watches.get(ferret) !== at) continue;
      this.watches.delete(ferret);
      await this.one(ferret, at).catch((error: unknown) =>
        this.ports.journal.record('fleet.warden_stop_check_failed', { sessionId: ferret, why: reasonOf(error) }),
      );
    }
  }

  private async one(ferret: string, at: number): Promise<void> {
    if (!(await this.ports.allowed().catch(() => false))) return;
    if ((await this.ports.look(ferret)) !== 'live' || this.ports.launchedSince(ferret, at)) return;
    const held = await this.ports.held(ferret).catch(() => 'whether a person holds it could not be checked');
    if (held !== undefined) {
      this.ports.journal.record('fleet.warden_stop_check_held', { sessionId: ferret, why: held });
      await this.tell(ferret, at, { code: 'held', reason: held });
      return;
    }
    // Everything above awaited: the final look and the launch check are made again right before the stop.
    if ((await this.ports.look(ferret)) !== 'live' || this.ports.launchedSince(ferret, at)) return;
    this.own.add(ferret);
    let failure: string | undefined;
    try {
      await this.ports.stop(ferret, STOP_CHECK_REASON);
    } catch (error) {
      failure = reasonOf(error);
    } finally {
      this.own.delete(ferret);
    }
    if (failure === undefined && (await this.ports.look(ferret).catch(() => 'unknown')) === 'ended') {
      this.ports.journal.record('fleet.warden_stop_checked', { sessionId: ferret });
      return;
    }
    // The second stop did not take: said once, never a third try.
    const reason = failure ?? 'it still shows as running after the second stop';
    this.ports.journal.record('fleet.warden_stop_check_unfinished', { sessionId: ferret, why: reason });
    await this.tell(ferret, at, { code: 'failed', reason });
  }

  private async tell(
    ferret: string,
    at: number,
    why: Extract<LeadRequest['cause'], { kind: 'stop_unfinished' }>['why'],
  ) {
    await this.ports
      .lead({
        sessionId: ferret,
        causeKey: `stop_unfinished:${at}:${why.code}`,
        cause: { kind: 'stop_unfinished', why },
      })
      .catch(() => undefined);
  }
}

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

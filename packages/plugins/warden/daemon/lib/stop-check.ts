/**
 * THE STOP CHECK (Warden piece 32, lifecycle › "Stop needs two tries"): after a REPORTED failed stop, Warden checks the
 * ferret really ended, and stops a survivor ONCE more.
 *
 * WHAT IS WATCHED. Ferrets says `ferret.stop_intent` for every ferret a stop is attempted on, before anything in it can
 * fail, whoever asked (the owner, a lead, a plugin, the Warden) and whether it came alone or as a lead's whole tree. The
 * same hook is said for a pane a MOVE or RESTART replaces and for a record settled over a pane already gone, so only
 * `intent: 'stop'` is watched: a failed replacement leaves the old ferret live with no new launch announced, and that is
 * no stop at all. The watch also keeps the LAUNCH the stop was of (the pane handle, taken inside Ferrets' queue); without
 * one nothing is proved and nothing is watched.
 *
 * A SURVIVOR is a ferret that is STILL LIVE (`starting`, `working` or `idle`) {@link STOP_CHECK_GRACE_MS} after its stop
 * was attempted. A stop settles the ferret `stopped` only after its harness has been stopped, so a stop Ferrets REJECTED
 * (the harness or runner failed, nothing was killed) leaves exactly a ferret the registry still shows live.
 *
 * A STOP THAT ONLY LOOKS FINISHED. The registry says `stopped` but the ferret's own pane still shows evidence of life
 * ({@link StopCheckPorts.survivor}: the attach-proved pane is readable, or a tool command still runs under it). It is
 * caught the same way, one grace after the stop: the lead is named the survivor ONCE PER LAUNCH (the cause key is the
 * launch, so a second stop of the same pane, or a daemon restart, says nothing again), and the stop is tried once more
 * through the same conditional stop port. THAT PORT LEAVES A RECORD ALREADY `stopped` ALONE (Ferrets' stop-only), so for
 * an ended record the retry is Ferrets' to honour and the Warden never signals a process itself; what the lead hears says
 * whether the pane was still there afterwards. A ferret that ended and a pane that survives are both read again inside
 * Ferrets' queue (`again`), exactly as for a live ferret.
 *
 * DECLARED GAP, "still holds its slot": Ferrets' settle drops the runner handle and frees the lease in the one write that
 * marks a ferret `stopped`, so no register of a slot an ended ferret holds exists for the Warden to read, and the side
 * terminals a finished ferret keeps are Terminals' own close-finished rule. Only the pane and process evidence is read.
 *
 * WHAT IT NEVER DOES, each a refusal with its own test:
 *
 * - touch a ferret that ended (nothing to do) or whose state could not be read (nothing is proved);
 * - touch a ferret that LAUNCHED again after its stop: the second stop is CONDITIONAL on the launch the stop was of and
 *   is judged INSIDE Ferrets' own queue for that ferret, right before anything is done, so a relaunch that completes
 *   between the look and the stop is never stopped (a newer launch is a new life, not a survivor);
 * - touch a ferret whose screen a person holds (a terminal viewer, a browser page that may be handed over, anything of
 *   Accounts'): asked AGAIN inside that queue, and an unreadable surface counts as held. The lead hears of it once;
 * - act on a watch a NEWER stop of the same ferret replaced while the check was in flight: the newer watch has its own
 *   grace;
 * - act while the Warden is off or the owner has not let it stop alone by rule (`mayActAlone.kill`, the one the stuck
 *   ladder's own stop sits on: this finishes a stop somebody else asked for, so it is a rule, never a verdict);
 * - try a SECOND time for a launch: once the check has stopped a launch, no later stop of that same launch is watched
 *   (its own `ferret.stop_intent` included, however late it is heard).
 *
 * THE CAUSE. The second stop goes through the same Ferrets stop as every Warden stop, so its cause line names the Warden
 * and says why. It can never weaken an earlier stop: an OWNER's stop is held by Ferrets in its own document, which no
 * later line (the Warden's included) moves, and the check never starts or resumes anything.
 *
 * Memory only. A daemon restart forgets the watches, which is safe: nothing is acted on that was not seen this life.
 */

import { OfflineRefusedError } from './offline-guard.ts';
import type { LeadRequest, LeadOutcome } from './lead-teller.ts';

/** How long a ferret has to end after its stop was attempted. A normal stop settles within a few seconds. */
export const STOP_CHECK_GRACE_MS = 30_000;

/** The reason the second stop is recorded with. */
export const STOP_CHECK_REASON = 'still running after its stop';

/** The most stops watched at once; the oldest is forgotten past it (a watch is only ever a reason to look). */
const MAX_WATCHES = 200;

/** What a ferret is, read once: still live, ended, or not readable. */
export type StopCheckLook = 'live' | 'ended' | 'unknown';

/**
 * What the conditional stop came to: `stopped` (Ferrets stopped it and answered), `moved` (the ferret is in another
 * launch than the one the stop was for: nothing was done) or `declined` (the check, asked again inside the queue, said no).
 */
export type StopCheckStopped = 'stopped' | 'moved' | 'declined';

export interface StopCheckPorts {
  /**
   * What of an ENDED ferret still runs, in a few words, or `undefined` when nothing is proved: its own pane read through
   * the attach proof, or a tool command under it. Total in effect: a throw reads as nothing proved.
   */
  survivor(ferret: string): Promise<string | undefined>;
  /** Whether the Warden is on and the owner lets it stop by rule (`mayActAlone.kill`). A throw reads as no. */
  allowed(): Promise<boolean>;
  /** The ferret's state in the registry, read fresh. */
  look(ferret: string): Promise<StopCheckLook>;
  /** Whether a launch of the ferret was announced after `ms`. */
  launchedSince(ferret: string, ms: number): boolean;
  /**
   * Why a person's hands are on the ferret (so it must not be stopped), or `undefined`. A check that cannot be made, a
   * surface that cannot be read and a read that takes too long all answer a reason (fail closed).
   */
  held(ferret: string): Promise<string | undefined>;
  /**
   * The Warden's stop through Ferrets, recorded as a Warden act, ONLY while the ferret is still in `launch`: `confirm` is
   * asked inside Ferrets' queue for that ferret right before the stop, and a `false` leaves the ferret untouched.
   * Rejects when Ferrets rejected the stop.
   */
  stopIf(ferret: string, launch: string, reason: string, confirm: () => Promise<boolean>): Promise<StopCheckStopped>;
  /** Tell the lead (or the owner's quiet notice): once per cause key. */
  lead(request: LeadRequest): Promise<LeadOutcome>;
  journal: { record(type: string, data: Readonly<Record<string, unknown>>): void };
  nowMs(): number;
}

/** One watched stop: when it was attempted and the launch it was of. */
interface Watch {
  readonly at: number;
  readonly launch: string;
}

/** The check of one watch while it runs: a newer stop, a launch of the ferret, or Ferrets' own answer flips `superseded`. */
interface Flight {
  superseded: boolean;
}

/** Why the check, asked again inside Ferrets' queue, did not go ahead; `held` is the only one the lead is told. */
type Verdict = { readonly kind: 'quiet' } | { readonly kind: 'held'; readonly why: string };

export class WardenStopCheck {
  /** Ferret → the stop last attempted on it. */
  private readonly watches = new Map<string, Watch>();
  /** Ferret → the launch the check itself has stopped: no later stop of that launch is watched. */
  private readonly spent = new Map<string, string>();
  /** Ferret → the check that is running for it right now. */
  private readonly flights = new Map<string, Flight>();
  /** The launches whose survivor the lead has been named (memory; the cause key holds it across a restart). */
  private readonly named = new Set<string>();

  constructor(private readonly ports: StopCheckPorts) {}

  /**
   * `ferret.stop_intent`: a stop of this ferret is being attempted. Only a real stop (`intent: 'stop'`) of a launch the hook
   * named is watched; a move's replacement, a settle over a gone pane, a payload that says nothing and the stop of a
   * launch this check already stopped are not.
   */
  stopping(ferret: string, intent: string | undefined, launch: string | undefined): void {
    if (intent !== 'stop' || launch === undefined) return;
    if (this.spent.get(ferret) === launch) return;
    const flight = this.flights.get(ferret);
    if (flight !== undefined) flight.superseded = true;
    this.watches.delete(ferret);
    this.watches.set(ferret, { at: this.ports.nowMs(), launch });
    for (const oldest of this.watches.keys()) {
      if (this.watches.size <= MAX_WATCHES) break;
      this.watches.delete(oldest);
    }
  }

  /** A launch of the ferret: whatever stop was watched is over, the ferret is a new life. */
  launched(ferret: string): void {
    this.watches.delete(ferret);
    this.spent.delete(ferret);
    const flight = this.flights.get(ferret);
    if (flight !== undefined) flight.superseded = true;
  }

  /** How many stops are being watched. */
  get watching(): number {
    return this.watches.size;
  }

  /** Check every stop whose grace has run out, once each. Total: nothing here throws. */
  async check(): Promise<void> {
    const now = this.ports.nowMs();
    const due = [...this.watches].filter(([, watch]) => now - watch.at >= STOP_CHECK_GRACE_MS);
    for (const [ferret, watch] of due) {
      // A stop attempted again meanwhile is a later watch with its own grace; this one is spent either way.
      if (this.watches.get(ferret) !== watch) continue;
      this.watches.delete(ferret);
      const flight: Flight = { superseded: false };
      this.flights.set(ferret, flight);
      try {
        await this.one(ferret, watch, flight);
      } catch (error) {
        this.ports.journal.record('fleet.warden_stop_check_failed', { sessionId: ferret, why: reasonOf(error) });
      } finally {
        if (this.flights.get(ferret) === flight) this.flights.delete(ferret);
      }
    }
  }

  private async one(ferret: string, watch: Watch, flight: Flight): Promise<void> {
    if (!(await this.ports.allowed().catch(() => false))) return;
    const first = await this.ports.look(ferret);
    if ((first !== 'live' && first !== 'ended') || this.ports.launchedSince(ferret, watch.at)) return;
    // An ended record is only a case when its pane is proved still there, and only once per launch.
    if (first === 'ended' && (this.named.has(watch.launch) || (await this.seen(ferret)) === undefined)) return;
    // Everything above awaited. The stop is CONDITIONAL on the launch the original stop was of, and Ferrets asks `confirm`
    // inside that ferret's own queue right before acting: everything is judged again there, with nothing able to
    // complete in between.
    const said: { verdict?: Verdict } = {};
    const confirm = async (): Promise<boolean> => {
      said.verdict = await this.again(ferret, watch, flight, first);
      return said.verdict === undefined;
    };
    let outcome: StopCheckStopped | undefined;
    let failure: string | undefined;
    try {
      outcome = await this.ports.stopIf(ferret, watch.launch, STOP_CHECK_REASON, confirm);
    } catch (error) {
      // Refused at the call because the internet went: nothing was stopped, so the launch is not spent and nothing is named; it is checked again.
      if (error instanceof OfflineRefusedError) {
        // The watch comes back for the next check, unless a launch or a newer stop of this ferret replaced it meanwhile.
        const replaced = flight.superseded;
        flight.superseded = true;
        this.spent.delete(ferret);
        if (!replaced && !this.watches.has(ferret)) this.watches.set(ferret, watch);
        return;
      }
      failure = reasonOf(error);
    }
    // Ferrets has answered: a `confirm` still reading (it ran past Ferrets' deadline) can no longer spend this launch, and one whose yes
    // was dropped did not stop it, so a later stop of the same launch is watched again.
    flight.superseded = true;
    if (outcome === 'declined' && said.verdict === undefined) this.spent.delete(ferret);
    if (failure === undefined && outcome === 'moved') {
      this.ports.journal.record('fleet.warden_stop_check_moved', { sessionId: ferret });
      return;
    }
    if (failure === undefined && outcome === 'declined') {
      // A throw from `confirm` itself was read as no inside Ferrets: that leaves no verdict, and a quiet end.
      const verdict = said.verdict;
      if (verdict?.kind === 'held') {
        this.ports.journal.record('fleet.warden_stop_check_held', { sessionId: ferret, why: verdict.why });
        await this.name(ferret, watch, { code: 'held', reason: verdict.why }, first === 'ended');
      }
      return;
    }
    if (failure === undefined && (await this.ports.look(ferret).catch(() => 'unknown')) === 'ended') {
      const running = await this.seen(ferret);
      // The read above awaited: a launch heard meanwhile is a new life, not a survivor, and nothing is said of the old one.
      if (this.ports.launchedSince(ferret, watch.at)) return;
      if (first === 'live' && running === undefined) {
        this.ports.journal.record('fleet.warden_stop_checked', { sessionId: ferret });
        return;
      }
      // Ended on the registry's word, and a pane that was (or still is) there: named once for this launch.
      const reason = running ?? 'its pane was still there before the second stop and is gone now';
      this.ports.journal.record('fleet.warden_stop_survivor', { sessionId: ferret, still: running !== undefined });
      await this.name(ferret, watch, { code: 'survived', reason, ended: running === undefined }, first === 'ended');
      return;
    }
    // An ended record that is no longer ended (or cannot be read) is a new life, or nothing proved: not a failed stop.
    if (failure === undefined && first === 'ended') {
      this.ports.journal.record('fleet.warden_stop_check_moved', { sessionId: ferret });
      return;
    }
    // The second stop did not take: said once, never a third try.
    const reason = failure ?? 'it still shows as running after the second stop';
    this.ports.journal.record('fleet.warden_stop_check_unfinished', { sessionId: ferret, why: reason });
    await this.name(ferret, watch, { code: 'failed', reason }, first === 'ended');
  }

  /** What still runs of an ended ferret, or `undefined`. Total. */
  private async seen(ferret: string): Promise<string | undefined> {
    return await this.ports.survivor(ferret).catch(() => undefined);
  }

  /**
   * The last look, inside Ferrets' queue: `undefined` means go ahead (and the launch is then spent, so the stop this makes
   * is never watched). Anything unproved is a no.
   */
  private async again(
    ferret: string,
    watch: Watch,
    flight: Flight,
    expected: 'live' | 'ended',
  ): Promise<Verdict | undefined> {
    if (flight.superseded) return { kind: 'quiet' };
    if (!(await this.ports.allowed().catch(() => false))) return { kind: 'quiet' };
    if ((await this.ports.look(ferret)) !== expected || this.ports.launchedSince(ferret, watch.at))
      return { kind: 'quiet' };
    // An ended record is acted on only while its pane is still proved there.
    if (expected === 'ended' && (await this.seen(ferret)) === undefined) return { kind: 'quiet' };
    const held = await this.ports.held(ferret).catch(() => 'whether a person holds it could not be checked');
    if (held !== undefined) return { kind: 'held', why: held };
    // A newer stop or a launch may have been heard while the reads above awaited.
    if (flight.superseded) return { kind: 'quiet' };
    this.spent.set(ferret, watch.launch);
    for (const oldest of this.spent.keys()) {
      if (this.spent.size <= MAX_WATCHES) break;
      this.spent.delete(oldest);
    }
    return undefined;
  }

  /**
   * Name the lead the stop's end, once. The end of an ENDED record's case (`byLaunch`) is keyed by its launch, whatever it
   * came to (a second stop of the same pane is the same news); every other end by when the stop was attempted.
   */
  private async name(
    ferret: string,
    watch: Watch,
    why: Extract<LeadRequest['cause'], { kind: 'stop_unfinished' }>['why'],
    byLaunch: boolean,
  ) {
    if (byLaunch || why.code === 'survived') {
      this.named.add(watch.launch);
      for (const oldest of this.named) {
        if (this.named.size <= MAX_WATCHES) break;
        this.named.delete(oldest);
      }
    }
    await this.ports
      .lead({
        sessionId: ferret,
        causeKey: byLaunch ? `stop_unfinished:${watch.launch}:ended` : `stop_unfinished:${watch.at}:${why.code}`,
        cause: { kind: 'stop_unfinished', why },
      })
      .catch(() => undefined);
  }
}

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

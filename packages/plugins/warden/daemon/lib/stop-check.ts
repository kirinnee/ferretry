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
 * A STOP THAT ONLY LOOKS FINISHED (detect and tell, never end). A stop that REPORTED SUCCESS settles the record `stopped` and
 * drops its pane handle, so the registry cannot say the pane lived on. The watch keeps the launch (the pane handle), and when
 * the grace has passed and the registry says `ended`, the check takes ONE READ-ONLY look at THAT pane (`paneLook`: Ferrets'
 * own ownership-checked read, a pane another ferret now holds is not alive): `gone` (only on the runner's positive proof) is
 * journalled `fleet.warden_stop_checked`; `alive` is journalled `fleet.warden_stop_check_unfinished` and the lead is told
 * ONCE per launch (the pane is still running, the Warden does not end it); anything unproved (an unavailable runner, an
 * unreadable pane, a refused or failing read) is `unknown` and journals `fleet.warden_stop_check_failed` only, never
 * "checked". NOTHING is ever stopped, signalled or killed from this path: a person may start viewing the pane between the
 * last read and any kill, and only a claim taken in Terminals (declared GAP, a later change) can close that race. Only
 * "the Warden is on" is asked for a look and a tell (no kill permission is spent), and the refusals below that are not about
 * stopping still hold: a relaunched or live-again ferret and a newer stop are left alone, and a launch is looked at once.
 *
 * ONE FINAL GATE closes every look, the finished stop's and the one after a retry: after its LAST await it reads the registry
 * and then the Warden-on flag fresh, and only if the watch is still current (no newer stop, no launch), the ferret still ended
 * and the launch not looked at already does it SPEND the launch (whatever the look found, unknown too, so a repeat stop notice
 * of it is ignored) and let the journal line and the tell happen. The judging, the spend, the journal and the call to the lead
 * port are ONE synchronous run after that last await: a launch announced "between the gate and the journal" cannot exist. Closing the retry callback is a different thing: it only
 * stops a late `confirm` from acting.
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
  /** Whether the Warden is on and the owner lets it stop by rule (`mayActAlone.kill`). A throw reads as no. */
  allowed(): Promise<boolean>;
  /** Whether the Warden is on (a read-only look and a tell need no kill permission). A throw reads as no. */
  enabled(): Promise<boolean>;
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
   * READ-ONLY: what Ferrets finds of THAT launch's pane for THAT ferret. `gone` only on the runner's positive proof; anything it
   * could not prove is `unknown`. Nothing is ever stopped. A rejection reads as `unknown`.
   */
  paneLook(ferret: string, launch: string): Promise<'alive' | 'gone' | 'unknown'>;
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

/**
 * The check of one watch while it runs. `superseded`: a newer stop or a launch of the ferret replaced this watch (every answer of
 * this check is moot). `closed`: Ferrets answered the retry, so the `confirm` callback can no longer spend the launch (a
 * `confirm` still reading answers no). They are separate: a closed callback says nothing of whether the world moved on.
 */
interface Flight {
  superseded: boolean;
  closed: boolean;
}

/** Why the check, asked again inside Ferrets' queue, did not go ahead; `held` is the only one the lead is told. */
type Verdict = { readonly kind: 'quiet' } | { readonly kind: 'held'; readonly why: string };

export class WardenStopCheck {
  /** Ferret → the stop last attempted on it. */
  private readonly watches = new Map<string, Watch>();
  /** Ferret → the launch the check itself has stopped: no later stop of that launch is watched. */
  private readonly spent = new Map<string, string>();
  /** Ferret → the launch whose pane the check has LOOKED at (or tried to): one look per launch, whatever it found. */
  private readonly looked = new Map<string, string>();
  /** Ferret → the check that is running for it right now. */
  private readonly flights = new Map<string, Flight>();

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
    this.looked.delete(ferret);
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
      const flight: Flight = { superseded: false, closed: false };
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
    if (!(await this.ports.enabled().catch(() => false))) return;
    const seen = await this.ports.look(ferret);
    if (this.ports.launchedSince(ferret, watch.at)) return;
    // The stop finished: only look (read-only), and tell.
    if (seen === 'ended') return await this.lookAndTell(ferret, watch, flight);
    if (seen !== 'live') return;
    // Stopping again is an act: it needs the kill permission.
    if (!(await this.ports.allowed().catch(() => false))) return;
    // Everything above awaited. The stop is CONDITIONAL on the launch the original stop was of, and Ferrets asks `confirm`
    // inside that ferret's own queue right before acting: everything is judged again there, with nothing able to
    // complete in between.
    const said: { verdict?: Verdict; asked: boolean } = { asked: false };
    const confirm = async (): Promise<boolean> => {
      said.asked = true;
      said.verdict = await this.again(ferret, watch, flight);
      return said.verdict === undefined;
    };
    let outcome: StopCheckStopped | undefined;
    let failure: string | undefined;
    try {
      outcome = await this.ports.stopIf(ferret, watch.launch, STOP_CHECK_REASON, confirm);
    } catch (error) {
      failure = reasonOf(error);
    }
    // Ferrets answered `stopped` WITHOUT asking `confirm`: the stop that was still running settled before this retry was queued,
    // so no retry was attempted and nothing says the pane is gone. Look at it (read-only) for the same watch; a newer stop or
    // a launch heard meanwhile ended the flight, and then there is nothing to do.
    if (failure === undefined && outcome === 'stopped' && !said.asked) {
      return await this.lookAndTell(ferret, watch, flight);
    }
    // Ferrets has answered: a `confirm` still reading (it ran past Ferrets' deadline) can no longer spend this launch, and one whose yes
    // was dropped did not stop it, so a later stop of the same launch is watched again. This closes the callback ONLY: whether a
    // newer stop or a launch replaced the watch stays `superseded`'s to say, for the look that follows.
    flight.closed = true;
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
        await this.tell(ferret, watch.at, { code: 'held', reason: verdict.why });
      }
      return;
    }
    if (failure === undefined && (await this.ports.look(ferret).catch(() => 'unknown')) === 'ended') {
      // The registry settled, but a settled record says nothing of the pane: look ONCE, read-only. Never a third stop.
      return await this.lookAndTell(ferret, watch, flight);
    }
    // The second stop did not take: said once, never a third try.
    const reason = failure ?? 'it still shows as running after the second stop';
    this.ports.journal.record('fleet.warden_stop_check_unfinished', { sessionId: ferret, why: reason });
    await this.tell(ferret, watch.at, { code: 'failed', reason });
  }

  /**
   * A stop that finished: ONE read-only look at its pane, and what it says: `gone` (checked), `alive` (journal, tell the lead
   * once), `unknown` (journal a failure only). Nothing is stopped. Both ways here (a finished stop, and the look after a retry)
   * end in the SAME gate ({@link admit}): nothing is journalled or told until it lets the answer through, and the journal and the tell
   * follow it with no await between.
   */
  private async lookAndTell(ferret: string, watch: Watch, flight: Flight): Promise<void> {
    if (flight.superseded || this.looked.get(ferret) === watch.launch) return;
    let found: 'alive' | 'gone' | 'unknown' = 'unknown';
    let failure: string | undefined;
    try {
      found = await this.ports.paneLook(ferret, watch.launch);
    } catch (error) {
      failure = reasonOf(error);
    }
    // THE FINAL GATE, inline: the two reads below are the LAST awaits. Everything after them (the judging, the spend, the
    // journal line and the call to the lead port) runs in this one continuation, so nothing can land between "accepted" and "told".
    const seen = await this.ports.look(ferret).catch((): StopCheckLook => 'unknown');
    const on = await this.ports.enabled().catch(() => false);
    if (!this.admit(ferret, watch, flight, on, seen)) return;
    if (found === 'gone') {
      this.ports.journal.record('fleet.warden_stop_checked', { sessionId: ferret });
      return;
    }
    if (found === 'alive') {
      this.ports.journal.record('fleet.warden_stop_check_unfinished', {
        sessionId: ferret,
        why: 'its pane is still running after its stop finished',
      });
      await this.tell(ferret, watch.at, { code: 'running' });
      return;
    }
    // Checked means PROVEN gone: a look that could not say journals its own failure and nothing more.
    this.ports.journal.record('fleet.warden_stop_check_failed', {
      sessionId: ferret,
      why: failure ?? 'whether its pane is alive could not be proved',
    });
  }

  /**
   * THE ONE FINAL GATE, the synchronous half: every answer of a pane look (a finished stop's, and the one after a retry) is judged
   * here from the registry and Warden-on reads the caller took as its LAST awaits, and the caller journals and tells in the same
   * continuation. This function never awaits, so the watch must still be current (no newer stop, no launch), the Warden on, the
   * ferret still ended and the launch not looked at already; only then is the launch SPENT (whatever the look found: alive, gone
   * or unknown, so a later stop notice of the same launch is ignored) and the caller may journal and tell.
   */
  private admit(ferret: string, watch: Watch, flight: Flight, on: boolean, seen: StopCheckLook): boolean {
    if (!on || seen !== 'ended') return false;
    if (flight.superseded || this.ports.launchedSince(ferret, watch.at)) return false;
    if (this.looked.get(ferret) === watch.launch) return false;
    this.looked.set(ferret, watch.launch);
    this.rememberSpent(ferret, watch.launch);
    return true;
  }

  private rememberSpent(ferret: string, launch: string): void {
    this.spent.set(ferret, launch);
    for (const oldest of this.spent.keys()) {
      if (this.spent.size <= MAX_WATCHES) break;
      this.spent.delete(oldest);
    }
  }

  /**
   * The last look, inside Ferrets' queue: `undefined` means go ahead (and the launch is then spent, so the stop this makes
   * is never watched). Anything unproved is a no.
   */
  private async again(ferret: string, watch: Watch, flight: Flight): Promise<Verdict | undefined> {
    if (flight.superseded || flight.closed) return { kind: 'quiet' };
    if (!(await this.ports.allowed().catch(() => false))) return { kind: 'quiet' };
    if ((await this.ports.look(ferret)) !== 'live' || this.ports.launchedSince(ferret, watch.at))
      return { kind: 'quiet' };
    const held = await this.ports.held(ferret).catch(() => 'whether a person holds it could not be checked');
    if (held !== undefined) return { kind: 'held', why: held };
    // A newer stop or a launch may have been heard while the reads above awaited.
    if (flight.superseded || flight.closed) return { kind: 'quiet' };
    this.rememberSpent(ferret, watch.launch);
    return undefined;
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

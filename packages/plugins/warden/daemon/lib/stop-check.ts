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
 * A STOP THAT ONLY LOOKS FINISHED. A stop that REPORTED SUCCESS settles the record `stopped` and drops its pane handle, so
 * the registry cannot say the pane lived on. The watch keeps the launch (the pane handle), and when the registry says
 * `ended` the check asks Ferrets once to end THAT pane (`endSurvivor`): Ferrets proves, inside the ferret's own queue,
 * that the pane is alive FOR THIS FERRET (a pane id another ferret now holds reads as gone), asks `confirm` only then,
 * stops it and reads it again. Every refusal below holds for this path too; `gone` (the common answer) is silent.
 *
 * THE LAST LOOK. The ferret's own pane (a person's console or `tmux attach`) is read after every slower surface (Accounts,
 * side terminals, browser pages), and THEN the kill permission is read: a screen opened or a permission taken back during a slow
 * read is seen. For a survivor the two reads are the RUNNER's last look (`endSurvivor`'s `beforeKill`): the runner asks them
 * after its own ownership proof and process preparation, immediately before its first destructive command, so no I/O of the
 * runner's own sits between the look and the kill; only then is the launch spent. A confirmed live retry whose record settled is
 * checked once, READ-ONLY, for a pane that lived on (`paneAlive`: Ferrets' own ownership-checked proof, with a confirm that always
 * says no): the lead hears of a survivor once and nothing is stopped a third time. `fleet.warden_stop_checked` is journalled only
 * for a pane PROVEN gone (the runner's own proof of absence): a pane that could not be read journals
 * `fleet.warden_stop_check_failed` and nothing more.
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
/** The reason a pane a finished stop left alive is ended with. */
export const STOP_CHECK_SURVIVOR_REASON = 'its pane was still alive after its stop finished';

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
  /** The ferret's state in the registry, read fresh. */
  look(ferret: string): Promise<StopCheckLook>;
  /** Whether a launch of the ferret was announced after `ms`. */
  launchedSince(ferret: string, ms: number): boolean;
  /**
   * Why a person's hands are on the ferret (so it must not be stopped), or `undefined`. A check that cannot be made, a
   * surface that cannot be read and a read that takes too long all answer a reason (fail closed). `launch` is the watched
   * launch (its pane handle): a stopped record has none, so the pane's own screen is read FOR THAT LAUNCH.
   */
  held(ferret: string, stopped: boolean, launch: string): Promise<string | undefined>;
  /**
   * The LAST look, and the only one that reads the ferret's own pane (a person's console or `tmux attach`): asked after every
   * other hold read, and followed only by the final permission read, so a screen opened while a slower surface was being read
   * is still seen. `undefined` is clear; anything unproved is a reason.
   * A stopped ferret with no watched launch has no pane to read and answers clear.
   */
  paneHeld(ferret: string, stopped: boolean, launch: string): Promise<string | undefined>;
  /**
   * READ-ONLY: whether THAT launch's pane is still alive for THAT ferret (Ferrets' own ownership-checked read; nothing is ever
   * stopped). `undefined` when it could not be proved.
   */
  paneAlive(ferret: string, launch: string): Promise<boolean | undefined>;
  /**
   * The Warden's stop through Ferrets, recorded as a Warden act, ONLY while the ferret is still in `launch`: `confirm` is
   * asked inside Ferrets' queue for that ferret right before the stop, and a `false` leaves the ferret untouched.
   * Rejects when Ferrets rejected the stop.
   */
  stopIf(ferret: string, launch: string, reason: string, confirm: () => Promise<boolean>): Promise<StopCheckStopped>;
  /**
   * Ends the pane of a ferret whose stop FINISHED but whose pane may still be alive (`gone`: it is not; `moved`: the ferret
   * is live again; `declined`: `confirm` said no; `stopped`/`survived`: the pane was alive and was stopped, and is gone
   * or still there; `unknown`: its absence could not be proved). `confirm` is asked inside Ferrets' queue, only once a live pane is
   * proved, and `beforeKill` is the LAST look, asked by the runner immediately before the first destructive command (the own-pane
   * viewer read, then the permission). Rejects when Ferrets cannot say.
   */
  endSurvivor(
    ferret: string,
    launch: string,
    reason: string,
    confirm: () => Promise<boolean>,
    beforeKill: () => Promise<boolean>,
  ): Promise<'gone' | 'unknown' | 'moved' | 'declined' | 'stopped' | 'survived'>;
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
    const seen = await this.ports.look(ferret);
    if ((seen !== 'live' && seen !== 'ended') || this.ports.launchedSince(ferret, watch.at)) return;
    if (seen === 'ended') return await this.survivor(ferret, watch, flight);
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
    // Ferrets answered `stopped` WITHOUT asking `confirm`: the stop that was still running settled before this retry was
    // queued, so no retry was attempted and the pane was never proved gone. Verify it through the guarded survivor path, for
    // the same watch (a newer stop or a launch heard meanwhile ended the flight: then there is nothing to do).
    if (failure === undefined && outcome === 'stopped' && !said.asked) {
      if (flight.superseded) return;
      return await this.survivor(ferret, watch, flight);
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
        await this.tell(ferret, watch.at, { code: 'held', reason: verdict.why });
      }
      return;
    }
    if (failure === undefined && (await this.ports.look(ferret).catch(() => 'unknown')) === 'ended') {
      // The registry settled, but a settled record says nothing of the pane: look ONCE, read-only, whether THAT pane lives on.
      // Never a third stop: a survivor here is only told to the lead.
      if (outcome === 'stopped') {
        const lived = await this.paneLived(ferret, watch);
        if (lived === 'alive') {
          const reason = 'its pane was still alive after the second stop';
          this.ports.journal.record('fleet.warden_stop_check_unfinished', { sessionId: ferret, why: reason });
          await this.tell(ferret, watch.at, { code: 'failed', reason });
          return;
        }
        // Checked means the pane is PROVEN gone: a probe that could not say has journalled its own failure and nothing more.
        if (lived === 'unknown') return;
      }
      this.ports.journal.record('fleet.warden_stop_checked', { sessionId: ferret });
      return;
    }
    // The second stop did not take: said once, never a third try.
    const reason = failure ?? 'it still shows as running after the second stop';
    this.ports.journal.record('fleet.warden_stop_check_unfinished', { sessionId: ferret, why: reason });
    await this.tell(ferret, watch.at, { code: 'failed', reason });
  }

  /** The read-only look after a retry that settled the record: `alive`, `gone` or `unknown` (journalled, nobody told). */
  private async paneLived(ferret: string, watch: Watch): Promise<'alive' | 'gone' | 'unknown'> {
    try {
      const alive = await this.ports.paneAlive(ferret, watch.launch);
      if (alive === undefined) throw new Error('whether its pane is alive could not be proved');
      return alive ? 'alive' : 'gone';
    } catch (error) {
      this.ports.journal.record('fleet.warden_stop_check_failed', { sessionId: ferret, why: reasonOf(error) });
      return 'unknown';
    }
  }

  /**
   * A stop that finished: is its pane still alive? Ferrets answers, and asks `confirm` only for a pane it proved alive for
   * this ferret. Quiet unless a person holds the screen, the pane was ended (journal) or it would not end (the lead is told).
   */
  private async survivor(ferret: string, watch: Watch, flight: Flight): Promise<void> {
    // Two looks: `confirm` (every read but the ferret's own pane, once a live pane is proved) and `beforeKill`, which the RUNNER
    // asks right before its first destructive command: the own pane's viewers, then the permission, then the launch is spent.
    const said: { verdict?: Verdict; last: boolean } = { last: false };
    const confirm = async (): Promise<boolean> => {
      said.verdict = await this.again(ferret, watch, flight, 'ended', false);
      return said.verdict === undefined;
    };
    const beforeKill = async (): Promise<boolean> => {
      said.verdict = await this.last(ferret, watch, flight, 'ended');
      said.last = true;
      return said.verdict === undefined;
    };
    let outcome: 'gone' | 'unknown' | 'moved' | 'declined' | 'stopped' | 'survived' | undefined;
    let failure: string | undefined;
    try {
      outcome = await this.ports.endSurvivor(ferret, watch.launch, STOP_CHECK_SURVIVOR_REASON, confirm, beforeKill);
    } catch (error) {
      failure = reasonOf(error);
    }
    flight.superseded = true;
    // A yes that was dropped (a deadline, a throw inside Ferrets or the runner) ended nothing: the launch is not spent.
    const approved = said.last && said.verdict === undefined;
    if (!approved) this.spent.delete(ferret);
    if (failure !== undefined) {
      this.ports.journal.record('fleet.warden_stop_check_failed', { sessionId: ferret, why: failure });
      if (approved) await this.tell(ferret, watch.at, { code: 'failed', reason: failure });
      return;
    }
    if (outcome === 'moved') this.ports.journal.record('fleet.warden_stop_check_moved', { sessionId: ferret });
    else if (outcome === 'unknown')
      // Not alive for this ferret, but its absence was not proved: nothing was touched, and nobody is told it ended.
      this.ports.journal.record('fleet.warden_stop_check_failed', {
        sessionId: ferret,
        why: 'whether its pane is alive could not be proved',
      });
    else if (outcome === 'declined') {
      if (said.verdict?.kind === 'held') {
        this.ports.journal.record('fleet.warden_stop_check_held', { sessionId: ferret, why: said.verdict.why });
        await this.tell(ferret, watch.at, { code: 'held', reason: said.verdict.why });
      }
    } else if (outcome === 'stopped' && approved)
      this.ports.journal.record('fleet.warden_stop_check_survivor_ended', { sessionId: ferret });
    else if (outcome === 'survived' && approved) {
      const reason = 'its pane was still alive after the Warden ended it';
      this.ports.journal.record('fleet.warden_stop_check_unfinished', { sessionId: ferret, why: reason });
      await this.tell(ferret, watch.at, { code: 'failed', reason });
    }
  }

  /**
   * The last look, inside Ferrets' queue: `undefined` means go ahead (and the launch is then spent, so the stop this makes
   * is never watched). Anything unproved is a no.
   */
  private async again(
    ferret: string,
    watch: Watch,
    flight: Flight,
    expected: StopCheckLook = 'live',
    final = true,
  ): Promise<Verdict | undefined> {
    if (flight.superseded) return { kind: 'quiet' };
    if (!(await this.ports.allowed().catch(() => false))) return { kind: 'quiet' };
    if ((await this.ports.look(ferret)) !== expected || this.ports.launchedSince(ferret, watch.at))
      return { kind: 'quiet' };
    const held = await this.ports
      .held(ferret, expected === 'ended', watch.launch)
      .catch(() => 'whether a person holds it could not be checked');
    if (held !== undefined) return { kind: 'held', why: held };
    return final ? await this.last(ferret, watch, flight, expected) : undefined;
  }

  /**
   * The LAST reads, in this order: the ferret's own pane (its viewers: a person can open a screen at any moment, and the read
   * is I/O), THEN the permission, judged AGAIN at the decision itself (the owner may have taken it back while anything above
   * awaited). Nothing is awaited after it: what follows is synchronous, and then the launch is spent. For a survivor the
   * runner asks this right before its first destructive command; for a live stop Ferrets stops the pane right after.
   */
  private async last(
    ferret: string,
    watch: Watch,
    flight: Flight,
    expected: StopCheckLook,
  ): Promise<Verdict | undefined> {
    const paneHeld = await this.ports
      .paneHeld(ferret, expected === 'ended', watch.launch)
      .catch(() => 'whether someone has its own screen open could not be checked');
    const stillAllowed = await this.ports.allowed().catch(() => false);
    if (!stillAllowed) return { kind: 'quiet' };
    if (flight.superseded || this.ports.launchedSince(ferret, watch.at)) return { kind: 'quiet' };
    if (paneHeld !== undefined) return { kind: 'held', why: paneHeld };
    this.spent.set(ferret, watch.launch);
    for (const oldest of this.spent.keys()) {
      if (this.spent.size <= MAX_WATCHES) break;
      this.spent.delete(oldest);
    }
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

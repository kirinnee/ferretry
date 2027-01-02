/**
 * The login health service AND the refresher's agent-login group: reads each login's OWN record every minute (and on a
 * hint), keeps its sign-in counter and ended level, tells Ferrets (`markLoginEnded` / `markLoginRestored`, idempotent on
 * `loginId + signIn`), and renews an IDLE Codex login AHEAD of its expiry — at 80 % of its token's life or 10 minutes before
 * expiry, whichever is first ({@link renewalDueAt}). A harness with no refresh that runs without a person (Claude) is not
 * faked: when due it is marked `needs_you`, and the later groups (tools, MCP servers) run after this one in the same pass.
 *
 * ## What decides, and what only hints
 * Only the login's own record decides that it ended (Claude's file says `loginEnded`, or a Codex refresh was refused for
 * good). A harness's screen or transcript only HINTS ({@link LoginHealth.hint}): it triggers one read, nothing more.
 *
 * ## Never blocks
 * A pass has a 45 s budget and defers the rest (round-robin from where it stopped). The file read is async through the
 * kernel's `credentials` root, size-capped. A Codex refresh is STARTED and returned from — never awaited inside the lane.
 *
 * ## Codex refresh only when nobody can race it
 * `store: ferretry` only; the login is alive and its renewal is due; no live ferret on it (a list that cannot be read counts
 * as "maybe"); no start under way (the launch lease); no refresh already running on it; at most 2 refreshes machine-wide at
 * once. A renewal that failed or changed nothing backs off ({@link renewalBackoffMs}); only the login's NAME is ever logged.
 *
 * ## The renew-now door
 * {@link LoginHealth.renewNow} is the one other way in: a caller that SAW a login fail asks for a renewal at once. It skips the
 * due time and the back-off, once per login per {@link RENEW_NOW_FLOOR_MS}, and keeps every guard above (single flight with the
 * loop, the leases, the machine-wide cap, store ferretry only) — plus, for Codex, "no live ferret but the reporter".
 */
import type { Clock } from '@ferretry/kernel/contract';
import type {
  LoginEnded,
  LoginEndedReason,
  LoginHealthState,
  LoginView,
  RenewNowAnswer,
  RenewNowWhy,
} from '../../../contract/index.ts';
import { instantFromEpochMs, milliseconds } from '@ferretry/std';
import type { RenewOutcome } from '../credentials/credential-status.ts';
import { SingleFlight } from '../credentials/token-refresh.ts';
import { type HarnessKind, isKind } from '../shared/harness.ts';
import {
  type Effect,
  type LoginHealthEntry,
  type Observation,
  observe,
  removed as removedStep,
  signedIn as signedInStep,
} from './ended-state.ts';
import type { RefreshLeases } from './refresh-leases.ts';
import { RENEW_NOW_FLOOR_MS, renewalBackoffMs, renewalDueAt, type RenewalRecord, renewalView } from './renewal.ts';

/** The cadence of the one loop: every minute, so a renewal is never later than a minute past its due time. */
export const HEALTH_INTERVAL_MS = 60 * 1_000;
/** One pass's total time; what is left defers to the next pass. */
export const HEALTH_BUDGET_MS = 45_000;
/** A hint reads at most once per login in this window. */
export const HINT_FLOOR_MS = 30_000;
/** Every step that reaches another plugin (the logins list, the roster, a mark) is given this long; a timeout is a "maybe". */
export const PORT_DEADLINE_MS = 5_000;
/** A login's own file read is given this long (the housekeeping worker's own deadline is 30 s). */
const READ_DEADLINE_MS = 25_000;
/** Refreshes running at once, machine-wide. */
const MAX_CONCURRENT_REFRESHES = 2;

/** A login whose renewal is a person's step and whose expiry is known: what asking ahead (W1-21) reads. */
export interface ExpiringLogin {
  readonly id: string;
  readonly harness: HarnessKind;
  /** When its access token expires (epoch ms). */
  readonly expiresAt: number;
}

/** One login the job may read. */
export interface HealthLogin {
  readonly id: string;
  readonly harness: HarnessKind;
}

/** What one read of a login's own record found. */
export interface HealthReading {
  readonly observation: Observation;
  /** Codex: when `auth.json` was last refreshed (epoch ms), when it said. */
  readonly lastRefreshAt?: number;
  /** When the access token expires (epoch ms), when the record says (Codex: the token's `exp`; Claude: its file's `expiresAt`). */
  readonly expiresAt?: number;
  /**
   * Claude: the record still holds a renewal token, so Claude Code renews the login itself the next time a ferret uses it and no
   * person is needed (the one fact every surface reads). `true` is the only word that says so; absent or `false` is today's rule.
   */
  readonly renewable?: boolean;
  /** Claude: the provider refused this sign-in although its file still holds a renewal token, so a person is needed after all. */
  readonly refused?: boolean;
}

/**
 * A group that runs AFTER the agent logins in the same pass (the refresher's order: agent logins, then tools, then MCP servers, then
 * asking ahead about whatever needs a person, W1-21). The slot exists so each adds a group, not a second loop; it must never throw.
 */
export interface RenewalGroup {
  readonly id: 'tools' | 'mcp-servers' | 'ask-ahead' | 'quota-clock';
  pass(signal: AbortSignal): Promise<void>;
}

/** One look at the terminal's own Claude sign-in file, for the mark only (the facts carry no token). */
export type TerminalLook =
  | { readonly kind: 'alive' }
  | { readonly kind: 'ended'; readonly reason: LoginEndedReason; readonly proof: string }
  | { readonly kind: 'unknown' }
  /** A machine where that file cannot say (macOS keeps the real sign-in in the keychain; an old file may lie beside it): never marked, and a mark that stands from before is cleared. */
  | { readonly kind: 'unseen' };

/** The two looks of the same proof must stand at least this far apart: a sign-in in the terminal writes the file anew, and one look can fall into the middle. */
export const TERMINAL_LOOKS_APART_MS = 60 * 1_000;

export interface LoginHealthPorts {
  /** The logins whose store Ferretry owns (`store: ferretry`): the only ones read. */
  logins(): Promise<readonly HealthLogin[]>;
  /** ONE read of the login's own record; `undefined` when it could not be made. */
  read(id: string): Promise<HealthReading | undefined>;
  /**
   * The logins kept in the TERMINAL's own folder (`store: host`), Claude only, and one read-only look at their shared file. These are a
   * look of their own, never part of {@link LoginHealthPorts.logins}: a login in this list is never renewed, refreshed, written, leased or
   * asked about ahead; the job only reads whether its file PROVES it ended, and marks it. Absent where there is no such reader.
   */
  readonly terminal?: {
    logins(): Promise<readonly HealthLogin[]>;
    look(): Promise<TerminalLook>;
  };
  /**
   * Live ferrets spending the login now, `except` (the renew-now reporter) left out; `undefined` when that cannot be said
   * (then no refresh runs).
   */
  liveFerrets(id: string, except?: string): Promise<number | undefined>;
  /** One login by id, owned or not; `undefined` when there is no such login. A throw is "could not be looked up". */
  find(id: string): Promise<(HealthLogin & { readonly owned: boolean }) | undefined>;
  /**
   * Runs the harness's own renewal for the login to its end (callers never await it inside the job) and says what it came to,
   * as one closed word. No token, no output crosses this port. Abort prevents a late spawn, and a started child must be
   * confirmed stopped before this resolves. `canStart`, when supplied, must still hold at the synchronous spawn boundary.
   */
  refresh(id: string, signal: AbortSignal, canStart?: () => boolean): Promise<RenewOutcome>;
  /** Ferrets' marks. Absent where Ferrets is not there or cannot do it. They may throw: that is counted, never fatal. */
  readonly marks?: {
    ended?(loginId: string, signIn: number, reason: string): Promise<void>;
    restored?(loginId: string, signIn: number): Promise<void>;
  };
  readonly store: {
    load(): Promise<LoginHealthState['logins']>;
    save(logins: LoginHealthState['logins']): Promise<void>;
  };
  /** Told when a login's counter or ended level changed (the row changes). */
  changed(id: string): void;
  warn(message: string, fields?: Record<string, string | number>): void;
}

export interface LoginHealthOptions {
  readonly clock: Pick<Clock, 'nowMs' | 'after'>;
  readonly leases: Pick<RefreshLeases, 'tryHoldRefresh' | 'launching' | 'launchVersion'>;
  /** The groups after the agent logins, in order (none today: tools and MCP servers are later pieces). */
  readonly groups?: readonly RenewalGroup[];
  /**
   * The daily Claude keep-alive switch. SHIPPED OFF and not implemented: it stays off until the idle-vs-cap measurement and a
   * terms check on synthetic turns are in (PLAN §1 Layer 1). Present so the decision is one visible place.
   */
  readonly claudeKeepAlive?: false;
}

export interface PassResult {
  readonly examined: number;
  readonly deferred: number;
  readonly refreshesStarted: number;
}

const wireEnded = (ended: NonNullable<LoginHealthEntry['ended']>): LoginEnded => ({
  signIn: ended.signIn,
  reason: ended.reason,
  since: instantFromEpochMs(ended.since),
});

export class LoginHealth {
  #held: Record<string, LoginHealthEntry> | undefined;
  #loading: Promise<void> | undefined;
  #saving: Promise<void> = Promise.resolve();
  #cursor = 0;
  /** The first look of a proof that a terminal sign-in ended: what it proved and when. A second look of the same proof, a minute on, marks. */
  readonly #terminalSeen = new Map<string, { readonly proof: string; readonly at: number }>();
  readonly #flight = new SingleFlight<boolean>();
  readonly #lastRead = new Map<string, number>();
  readonly #refreshing = new Set<string>();
  /** Per login, how many renewals have ended: a reading remembers the number it began under (never reset, so it only goes up). */
  readonly #generation = new Map<string, number>();
  /** Logins whose mark to Ferrets is on its way (one at a time per login), and the newest one waiting behind it. */
  readonly #marking = new Set<string>();
  readonly #queuedMark = new Map<string, Effect>();
  /** What the refresher knows of each login's renewals: the next due time, the last result, the back-off. */
  readonly #renewals = new Map<string, RenewalRecord>();
  /** Claude's file has an expiry and no issue time: the instant a NEW expiry was first seen stands for it (within a minute). */
  readonly #tokens = new Map<
    string,
    { readonly expiresAt: number; readonly seenAt: number; readonly exact: boolean }
  >();
  /** Logins whose renewal needs a person (no refresh of the harness's own that runs without one), by id, with their last known expiry. */
  readonly #expiring = new Map<string, ExpiringLogin>();
  /** The held document was PRESENT but could not be read: it is never written over (the first warning is the only one). */
  #unreadable = false;

  constructor(
    private readonly ports: LoginHealthPorts,
    private readonly options: LoginHealthOptions,
  ) {}

  /** Loads the held state once (a damaged or absent file reads as none held: every login starts at counter 0). */
  load(): Promise<void> {
    this.#loading ??= this.ports.store
      .load()
      .catch(() => {
        // A document that is there but cannot be read is NOT "none held": saving over it would restart every counter at 0
        // and repeat keys (`loginId + signIn`) other plugins may have closed. It is kept in memory until the next restart.
        this.#unreadable = true;
        this.ports.warn('the login health state could not be read; it is kept in memory and left as it is on disk');
        return {};
      })
      .then(logins => {
        this.#held = { ...logins };
      });
    return this.#loading;
  }

  /**
   * At boot: states every SAVED ended level to Ferrets at once, from the held state alone (no file read, no wait for the first
   * pass), so a ferret already `login_ended` that exits right after a restart is not read as a crash. Idempotent on
   * `loginId + signIn`; the passes state it again.
   */
  async reassertEnded(): Promise<void> {
    await this.load();
    for (const [id, entry] of Object.entries(this.#held ?? {})) {
      if (entry.ended !== undefined)
        this.#mark(id, { kind: 'ended', signIn: entry.ended.signIn, reason: entry.ended.reason });
    }
  }

  /** What a row carries: the counter and, while it holds, the ended level. A cache read; nothing before the first load. */
  peek(id: string): Pick<LoginView, 'signInCounter' | 'ended' | 'renewal'> | undefined {
    const entry = this.#held?.[id];
    if (entry === undefined) return undefined;
    const renewal = renewalView(this.#renewals.get(id));
    return {
      signInCounter: entry.signIn,
      ...(entry.ended === undefined ? {} : { ended: wireEnded(entry.ended) }),
      ...(renewal === undefined ? {} : { renewal }),
    };
  }

  /**
   * The logins that will need a person (a harness with no quiet renewal: Claude) and whose expiry is known, whether or not a renewal is
   * due yet: asking ahead (W1-21) starts 30 minutes before the expiry, well before the renewal's own due time. A login a live ferret is
   * on is left out (a running Claude renews its own login), and so is one whose roster cannot be read (the next pass asks again).
   */
  async needsYouSoon(): Promise<readonly ExpiringLogin[]> {
    const found: ExpiringLogin[] = [];
    for (const login of [...this.#expiring.values()].toSorted((a, b) => a.expiresAt - b.expiresAt)) {
      const asked = await this.#within(() => this.ports.liveFerrets(login.id), PORT_DEADLINE_MS).catch(() => undefined);
      if (asked !== undefined && !asked.timedOut && asked.value === 0) found.push(login);
    }
    return found;
  }

  /** Refreshes now running, for the machine-wide cap and for tests. */
  get refreshing(): ReadonlySet<string> {
    return this.#refreshing;
  }

  /**
   * One pass over the logins from where the last one stopped, inside `HEALTH_BUDGET_MS`. A login is read through its own
   * single flight, so a hint arriving during the pass joins it.
   */
  async pass(signal: AbortSignal): Promise<PassResult> {
    const result = await this.#agentLogins(signal);
    // Agent logins are done; the later groups (tools, MCP servers) follow, in order. One group's trouble never stops the next.
    for (const group of this.options.groups ?? []) {
      if (signal.aborted) break;
      await group.pass(signal).catch(() => {
        this.ports.warn('a renewal group failed; the next pass tries again', { group: group.id });
      });
    }
    return result;
  }

  /** The first group: every login whose store Ferretry owns, read and (Codex) renewed ahead. */
  async #agentLogins(signal: AbortSignal): Promise<PassResult> {
    await this.load();
    const started = this.options.clock.nowMs();
    const listed = await this.#within(() => this.ports.logins(), PORT_DEADLINE_MS);
    // No list in time: nothing is examined and nothing is judged removed (the next pass tries again).
    if (listed.timedOut) {
      this.ports.warn('the logins list did not answer in time; this pass read nothing');
      return { examined: 0, deferred: 0, refreshesStarted: 0 };
    }
    const logins = listed.value;
    // The terminal's own sign-in is a look of its own beside the list above, never a wider one: nothing below is done to it.
    const terminal = await this.#terminalList();
    // A login held in state and gone from the list was removed (a missed event is caught here): its counter moves up once.
    // A terminal list that could not be had judges nothing removed: the logins in it are not known to be gone.
    const present = new Set([...logins, ...(terminal ?? [])].map(login => login.id));
    if (terminal !== undefined || this.ports.terminal === undefined) {
      for (const [id, entry] of Object.entries(this.#held ?? {})) {
        if (!present.has(id) && entry.alive) await this.onRemoved(id);
      }
    }
    await this.#lookAtTerminal(terminal ?? [], signal);
    if (logins.length === 0) return { examined: 0, deferred: 0, refreshesStarted: 0 };
    let examined = 0;
    let refreshesStarted = 0;
    const first = this.#cursor % logins.length;
    for (let offset = 0; offset < logins.length; offset += 1) {
      if (signal.aborted || this.options.clock.nowMs() - started >= HEALTH_BUDGET_MS) break;
      const login = logins[(first + offset) % logins.length] as HealthLogin;
      examined += 1;
      this.#cursor = first + offset + 1;
      const startedRefresh = await this.#flight
        .run(login.id, async () => {
          this.#lastRead.set(login.id, this.options.clock.nowMs());
          return (await this.#examine(login, true)).started;
        })
        .catch(() => false);
      if (startedRefresh) refreshesStarted += 1;
    }
    return { examined, deferred: logins.length - examined, refreshesStarted };
  }

  /** The terminal's own Claude logins, or `undefined` when there is no reader or the list could not be had in time. */
  async #terminalList(): Promise<readonly HealthLogin[] | undefined> {
    const terminal = this.ports.terminal;
    if (terminal === undefined) return [];
    const listed = await this.#within(() => terminal.logins(), PORT_DEADLINE_MS).catch(() => undefined);
    return listed === undefined || listed.timedOut ? undefined : listed.value;
  }

  /**
   * One read-only look at the terminal's sign-in file, applied to every login kept there. ENDED only when the file PROVES it and the same
   * proof stood at an earlier look at least {@link TERMINAL_LOOKS_APART_MS} ago; a file that is absent, half written, unreadable or
   * unsure marks nothing and clears nothing; a good file clears the mark by itself (the sign-in the person made in the terminal). Nothing is
   * stored for a login that was never marked, and no renewal, refresh, lease or ask-ahead is ever made here.
   */
  async #lookAtTerminal(logins: readonly HealthLogin[], signal: AbortSignal): Promise<void> {
    const terminal = this.ports.terminal;
    if (terminal === undefined || logins.length === 0 || signal.aborted) return;
    const looked = await this.#within(() => terminal.look(), READ_DEADLINE_MS).catch(() => undefined);
    const look: TerminalLook = looked === undefined || looked.timedOut ? { kind: 'unknown' } : looked.value;
    const now = this.options.clock.nowMs();
    for (const login of logins) {
      await this.#flight.run(login.id, async () => {
        const held = this.#held?.[login.id];
        let observation: Observation = { kind: 'unknown' };
        if (look.kind === 'alive' || look.kind === 'unseen') {
          this.#terminalSeen.delete(login.id);
          // A login that was never marked has nothing to clear and nothing is stored for it. (An unseen file clears a mark that stands
          // from before, a home carried over from another machine: that mark could never be proved here, so it cannot be kept.)
          if (held?.ended === undefined) return false;
          observation = { kind: 'alive' };
        } else if (look.kind === 'ended') {
          const first = this.#terminalSeen.get(login.id);
          if (held?.ended !== undefined) observation = { kind: 'ended', reason: look.reason };
          else if (first === undefined || first.proof !== look.proof)
            this.#terminalSeen.set(login.id, { proof: look.proof, at: now });
          else if (now - first.at >= TERMINAL_LOOKS_APART_MS) observation = { kind: 'ended', reason: look.reason };
        } else {
          // An unsure look breaks the run of looks: the next proof starts again.
          this.#terminalSeen.delete(login.id);
        }
        if (observation.kind === 'unknown' && held === undefined) return false;
        const step = observe(held, observation, now);
        await this.#apply(login.id, step.entry, step.changed, step.effect);
        return false;
      });
    }
  }

  /**
   * A harness said this login may have ended. Reads its file once soon: callers that hint while a read runs join it, and a
   * login read less than {@link HINT_FLOOR_MS} ago is not read again. Never throws, never waits for the caller.
   */
  hint(id: string): void {
    void this.#hinted(id).catch(() => undefined);
  }

  async #hinted(id: string): Promise<void> {
    await this.load();
    if (this.#flight.busy(id)) {
      await this.#flight.run(id, async () => false);
      return;
    }
    if (this.#withinFloor(id)) return;
    const listed = await this.#within(() => this.ports.logins(), PORT_DEADLINE_MS);
    if (listed.timedOut) return;
    const login = listed.value.find(candidate => candidate.id === id);
    if (login === undefined) return;
    // The floor again, after the await: a read that finished while the list was coming back already answered this hint.
    if (this.#withinFloor(id)) return;
    if (this.#flight.busy(id)) {
      await this.#flight.run(id, async () => false);
      return;
    }
    await this.#flight.run(id, async () => {
      this.#lastRead.set(id, this.options.clock.nowMs());
      await this.#examine(login, false);
      return false;
    });
  }

  #withinFloor(id: string): boolean {
    const last = this.#lastRead.get(id);
    return last !== undefined && this.options.clock.nowMs() - last < HINT_FLOOR_MS;
  }

  /**
   * Runs `work` against a deadline. A rejection propagates; a timeout answers `timedOut` and the work, when it ends later,
   * is ignored (its own rejection is swallowed so it never surfaces as an unhandled one).
   */
  async #within<T>(
    work: () => Promise<T>,
    deadlineMs: number,
  ): Promise<{ readonly timedOut: false; readonly value: T } | { readonly timedOut: true }> {
    const running = work();
    running.catch(() => undefined);
    let cancel: () => void = () => undefined;
    const timeout = new Promise<{ readonly timedOut: true }>(resolve => {
      cancel = this.options.clock.after(milliseconds(deadlineMs), () => resolve({ timedOut: true }));
    });
    try {
      return await Promise.race([running.then(value => ({ timedOut: false as const, value })), timeout]);
    } finally {
      cancel();
    }
  }

  /** `LoginSignedIn`: the counter goes up and the ended level clears at once; the next read decides the new sign-in. */
  async onSignedIn(id: string): Promise<void> {
    await this.load();
    const step = signedInStep(this.#held?.[id]);
    await this.#apply(id, step.entry, step.changed, step.effect);
    this.#lastRead.delete(id);
    this.#record(id, { failures: 0 });
    this.#tokens.delete(id);
  }

  /**
   * A login was removed. Its entry is KEPT (never deleted) with the counter one higher, so the counter is monotonic per
   * id for ever: an id removed and added again always has a strictly higher number than before.
   */
  async onRemoved(id: string): Promise<void> {
    await this.load();
    const held = this.#held?.[id];
    if (held === undefined) return;
    const step = removedStep(held);
    await this.#apply(id, step.entry, step.changed, undefined);
    this.#lastRead.delete(id);
    this.#renewals.delete(id);
    this.#tokens.delete(id);
    this.#expiring.delete(id);
  }

  /** Reads one login, applies the step, and (a pass only) may start an idle Codex renewal: whether it did, and what was read. */
  async #examine(
    login: HealthLogin,
    mayRefresh: boolean,
  ): Promise<{ readonly started: boolean; readonly reading: HealthReading | undefined }> {
    // Which renewal generation of this login this reading belongs to: a reading begun before a renewal ended is stale after it.
    const generation = this.#generation.get(login.id) ?? 0;
    const reading = await this.#readLogin(login);
    const prev = this.#held?.[login.id];
    const step = observe(prev, reading?.observation ?? { kind: 'unknown' }, this.options.clock.nowMs());
    await this.#apply(login.id, step.entry, step.changed, step.effect);
    if (reading?.observation.kind === 'alive') this.#schedule(login, reading, this.options.clock.nowMs());
    // A login that ended has no expiry to ask ahead about; one whose read failed or said nothing keeps what was known.
    if (reading?.observation.kind === 'ended') this.#expiring.delete(login.id);
    // A refused one was not listed while it could renew itself: it is from here on.
    if (reading?.refused === true) this.#trackExpiry(login, reading);
    if (!mayRefresh || reading === undefined || reading.observation.kind !== 'alive')
      return { started: false, reading };
    return { started: await this.#renewAhead(login, reading, generation), reading };
  }

  /** One bounded read; a timeout or a throw reads as "could not be made". */
  async #readLogin(login: HealthLogin): Promise<HealthReading | undefined> {
    const read = await this.#within(() => this.ports.read(login.id), READ_DEADLINE_MS).catch(() => undefined);
    return read === undefined || read.timedOut ? undefined : read.value;
  }

  async #apply(id: string, entry: LoginHealthEntry, changed: boolean, effect: Effect | undefined): Promise<void> {
    if (this.#held === undefined) return;
    const renewNowAt = this.#held[id]?.renewNowAt;
    this.#held[id] = { ...entry, ...(renewNowAt === undefined ? {} : { renewNowAt }) };
    if (changed) {
      this.#persist();
      this.ports.changed(id);
    }
    if (effect !== undefined) this.#mark(id, effect);
  }

  /**
   * Tells Ferrets, WITHOUT the lane waiting for the answer: a mark that stalls behind Ferrets' own queue must not hold the
   * shared housekeeping lane. One mark per login is on its way at a time (the newest one waits behind it); each is given
   * {@link PORT_DEADLINE_MS}, and a timeout counts like a throw. The next pass states the level again either way.
   */
  #mark(id: string, effect: Effect): void {
    if (this.#marking.has(id)) {
      this.#queuedMark.set(id, effect);
      return;
    }
    this.#marking.add(id);
    void this.#sendMark(id, effect).finally(() => {
      this.#marking.delete(id);
      const next = this.#queuedMark.get(id);
      if (next === undefined) return;
      this.#queuedMark.delete(id);
      this.#mark(id, next);
    });
  }

  async #sendMark(id: string, effect: Effect): Promise<void> {
    const failed = (): void =>
      this.ports.warn('Ferrets did not take the login mark; it is sent again on the next pass', {
        login: id,
        signIn: effect.signIn,
      });
    try {
      const sent = await this.#within(
        () =>
          (effect.kind === 'ended'
            ? this.ports.marks?.ended?.(id, effect.signIn, effect.reason)
            : this.ports.marks?.restored?.(id, effect.signIn)) ?? Promise.resolve(),
        PORT_DEADLINE_MS,
      );
      if (sent.timedOut) failed();
    } catch {
      failed();
    }
  }

  #persist(): Promise<boolean> {
    if (this.#unreadable) return Promise.resolve(false);
    const snapshot = { ...this.#held };
    const saved = this.#saving
      .then(() => this.ports.store.save(snapshot))
      .then(() => true)
      .catch(() => {
        this.ports.warn('the login health state could not be saved');
        return false;
      });
    this.#saving = saved.then(() => undefined);
    return saved;
  }

  /** Resolves once every save started so far has finished (tests, and a clean stop). */
  settled(): Promise<void> {
    return this.#saving;
  }

  /** What a row reports changed: tell the rows (the cached lists are dropped) only when it differs. */
  #record(id: string, next: RenewalRecord): void {
    const before = JSON.stringify(renewalView(this.#renewals.get(id)));
    this.#renewals.set(id, next);
    if (JSON.stringify(renewalView(next)) !== before) this.ports.changed(id);
  }

  /** Records `needs_you` for the expiry that is due: said once for it, and again only when a new sign-in brings a new expiry. */
  #noteNeedsYou(id: string, forExpiry: number | undefined): void {
    const held = this.#renewals.get(id) ?? { failures: 0 };
    this.#record(id, { ...held, forExpiry, last: { at: this.options.clock.nowMs(), result: 'needs_you' } });
  }

  /** When this login's access token was issued: Codex says (`last_refresh`); Claude's is when its newest expiry was first seen. */
  #issuedAt(login: HealthLogin, reading: HealthReading, now: number): number | undefined {
    if (reading.expiresAt === undefined) return undefined;
    if (isKind(login.harness, 'codex')) return reading.lastRefreshAt;
    const seen = this.#tokens.get(login.id);
    if (seen === undefined) this.#tokens.set(login.id, { expiresAt: reading.expiresAt, seenAt: now, exact: false });
    else if (seen.expiresAt !== reading.expiresAt)
      this.#tokens.set(login.id, { expiresAt: reading.expiresAt, seenAt: now, exact: true });
    const held = this.#tokens.get(login.id);
    return held?.exact === true ? held.seenAt : undefined;
  }

  /** Works out when the login is next due (after any back-off), keeps it for the row, and returns the plain due time. */
  #schedule(login: HealthLogin, reading: HealthReading, now: number): number | undefined {
    const issuedAt = this.#issuedAt(login, reading, now);
    const dueAt = renewalDueAt({
      ...(issuedAt === undefined ? {} : { issuedAt }),
      ...(reading.expiresAt === undefined ? {} : { expiresAt: reading.expiresAt }),
    });
    const known = this.#renewals.get(login.id) ?? { failures: 0 };
    // A new expiry (signed back in) retires the `needs_you` said for the old one: the next due time says it afresh.
    const stale =
      known.last?.result === 'needs_you' &&
      reading.expiresAt !== undefined &&
      known.forExpiry !== reading.expiresAt &&
      (known.forExpiry !== undefined || reading.expiresAt > now);
    // A Claude login with its renewal token needs nobody: a `needs_you` held for it (written before this rule, without trying
    // anything) falls away here, on the next pass, with no clean-up.
    const unneeded = known.last?.result === 'needs_you' && reading.renewable === true;
    const held: RenewalRecord = stale || unneeded ? { ...known, last: undefined, forExpiry: undefined } : known;
    // A Claude login with its renewal token is never renewed by Ferretry, so no renewal time is promised for it.
    const nextAt = dueAt === undefined || reading.renewable === true ? undefined : Math.max(dueAt, held.notBefore ?? 0);
    this.#record(login.id, { ...held, ...(nextAt === undefined ? { nextAt: undefined } : { nextAt }) });
    return dueAt;
  }

  /**
   * The agent-login renewal. Not due: nothing. Due on a harness with no refresh that runs without a person: `needs_you` once
   * for this expiry (part C asks), and only when no live ferret is on it (a live Claude renews its own login). Due on Codex:
   * the guards, then the harness's own refresh, STARTED and returned from. When it ends, the result and the back-off are
   * recorded FIRST and the login is released AFTER, with no wait between: a pass can never see it idle and not backed off.
   */
  async #renewAhead(login: HealthLogin, reading: HealthReading, generation: number): Promise<boolean> {
    const dueAt = this.#schedule(login, reading, this.options.clock.nowMs());
    this.#trackExpiry(login, reading);
    if (dueAt === undefined || this.options.clock.nowMs() < dueAt) return false;
    const live = async (): Promise<boolean> => {
      // "Maybe a ferret is on it" is a no: a roster that cannot be read, or not in time, never starts a renewal.
      const asked = await this.#within(() => this.ports.liveFerrets(login.id), PORT_DEADLINE_MS).catch(() => undefined);
      return asked === undefined || asked.timedOut || asked.value !== 0;
    };
    if (!isKind(login.harness, 'codex')) {
      // A login that holds its renewal token is no work for a person: nothing is said, and a mark from before falls away.
      if (reading.renewable === true) return false;
      const said = this.#renewals.get(login.id);
      if (said?.last?.result === 'needs_you' && said.forExpiry === reading.expiresAt) return false;
      if (!(await live()) && reading.expiresAt !== undefined) this.#noteNeedsYou(login.id, reading.expiresAt);
      return false;
    }
    if (this.#blocked(login.id, generation, false) || (await live())) return false;
    // Re-check after the await: another login's start may have taken the cap, or a start may have begun on this one.
    if (this.#blocked(login.id, generation, false)) return false;
    const release = this.options.leases.tryHoldRefresh(login.id);
    if (release === undefined) return false;
    this.#refreshing.add(login.id);
    // START AND RETURN: the lane never waits for the harness child.
    void this.#refreshToEnd(login, reading, release);
    return true;
  }

  /**
   * Whether a refresh may not start on this login now: the machine-wide cap, one already running on it, a start under way, the
   * back-off (unless `skipBackoff`: the renew-now door's one skip), or a reading that began before the last renewal ended.
   */
  #blocked(id: string, generation: number, skipBackoff: boolean): boolean {
    const held = this.#renewals.get(id);
    return (
      this.#refreshing.size >= MAX_CONCURRENT_REFRESHES ||
      this.#refreshing.has(id) ||
      this.options.leases.launching(id) ||
      (!skipBackoff && (held?.notBefore ?? 0) > this.options.clock.nowMs()) ||
      // This reading began before the last renewal ended: it describes the login as it was, not as it is. A counter, not a
      // clock: a renewal that ends in the same millisecond as a read began is still told apart.
      generation !== (this.#generation.get(id) ?? 0)
    );
  }

  /**
   * Runs the harness's refresh to its end under a lease the caller already holds, records what it came to, lets the login go,
   * and reads it once more for its new expiry. The loop starts it and returns; the renew-now door awaits it. Never throws.
   */
  async #refreshToEnd(
    login: HealthLogin,
    reading: HealthReading,
    release: () => void,
    canStart?: () => boolean,
  ): Promise<RenewOutcome> {
    // This deadline includes the catalog, status flight, store reads/writes and child. Cancellation is cooperative:
    // the port returns only after a late spawn is prevented or an existing child is confirmed stopped.
    const controller = new AbortController();
    const cancel = this.options.clock.after(milliseconds(30_000), () => controller.abort());
    let outcome: RenewOutcome;
    try {
      outcome = await this.ports.refresh(login.id, controller.signal, canStart);
    } catch {
      outcome = 'unavailable';
    } finally {
      cancel();
    }
    try {
      try {
        // Record the result and the back-off FIRST, then let the login go: no await between the two.
        this.#renewed(login.id, outcome);
      } finally {
        this.#refreshing.delete(login.id);
        release();
      }
      // Then read the login once more, for its new expiry: the next due time follows it.
      const after: { reading?: HealthReading } = {};
      await this.#flight.run(login.id, async () => {
        this.#lastRead.set(login.id, this.options.clock.nowMs());
        after.reading = (await this.#examine(login, false)).reading;
        return false;
      });
      // A read that joined the pass still running leaves no newer reading: the one that started this renewal stands.
      this.#schedule(login, after.reading ?? reading, this.options.clock.nowMs());
    } catch {
      // A throwing warning, row change or read never strands the lease (released above) and never reaches the caller.
    }
    return outcome;
  }

  /**
   * THE RENEW-NOW DOOR. A caller that saw this login fail (`reporter` is the failing ferret's id) asks for a renewal now. The
   * login's own file is read FIRST, through the loop's single flight; a file that says it ended answers `ended` and renews
   * nothing (dead-login handling owns it). Claude has no refresh without a person: `needs_you`, recorded like the loop's.
   * Codex skips the due time and the back-off ONCE per {@link RENEW_NOW_FLOOR_MS} and keeps every other guard; the refresh runs to
   * its end here (the caller awaits it). Never throws; only the login's NAME is logged.
   */
  async renewNow(id: string, reporter: string): Promise<RenewNowAnswer> {
    const launchVersion = this.options.leases.launchVersion(id);
    await this.load();
    const refused = (why: RenewNowWhy): RenewNowAnswer => ({ outcome: 'refused', why });
    const found = await this.#within(() => this.ports.find(id), PORT_DEADLINE_MS).catch(() => undefined);
    // "Could not look it up" is a refusal, never a guess: nothing is run on a login nobody could name.
    if (found === undefined || found.timedOut) return refused('busy');
    const login = found.value;
    if (login === undefined) return refused('unknown_login');
    if (!login.owned) return refused('not_owned');
    // The loop (or a hint) may be reading it right now: wait for that, then take the flight ourselves.
    while (this.#flight.busy(id)) await this.#flight.run(id, async () => false);
    const decided: { answer?: RenewNowAnswer; reading?: HealthReading; release?: () => void } = {};
    await this.#flight
      .run(id, async () => {
        this.#lastRead.set(id, this.options.clock.nowMs());
        const generation = this.#generation.get(id) ?? 0;
        const { reading } = await this.#examine(login, false);
        if (reading === undefined || reading.observation.kind === 'unknown') {
          decided.answer = refused('busy');
        } else if (reading.observation.kind === 'ended') {
          decided.answer = { outcome: 'ended' };
        } else if (!isKind(login.harness, 'codex')) {
          // Nothing is tried, so nothing is recorded for a login that renews itself; the caller still hears that no quiet renewal exists.
          if (reading.renewable !== true) this.#noteNeedsYou(id, reading.expiresAt);
          decided.answer = { outcome: 'needs_you' };
        } else {
          decided.reading = reading;
          decided.answer = await this.#admit(login, reporter, generation, launchVersion, decided);
        }
        return false;
      })
      .catch(() => {
        // A read or a row change that threw before anything was started: nothing ran, and the door never throws.
        decided.answer = refused('busy');
      });
    const { answer, reading, release } = decided;
    if (answer !== undefined) return answer;
    return await this.#runNow(
      login,
      reading as HealthReading,
      release as () => void,
      () => this.options.leases.launchVersion(id) === launchVersion,
    );
  }

  /**
   * The Codex guards of the renew-now door, in order: the floor, the cap/lease/launch/generation, "nobody but the reporter" (a
   * roster that cannot be read is "somebody"), then the lease. `undefined` means admitted: the lease is in `out.release`.
   */
  async #admit(
    login: HealthLogin,
    reporter: string,
    generation: number,
    launchVersion: number,
    out: { release?: () => void },
  ): Promise<RenewNowAnswer | undefined> {
    const refused = (why: RenewNowWhy): RenewNowAnswer => ({ outcome: 'refused', why });
    // Only the run that reported this failure may be exempted, never a relaunch during the request's initial reads.
    if (this.options.leases.launchVersion(login.id) !== launchVersion) return refused('busy');
    const last = this.#held?.[login.id]?.renewNowAt;
    if (last !== undefined && this.options.clock.nowMs() - last < RENEW_NOW_FLOOR_MS) return refused('floor');
    if (this.#blocked(login.id, generation, true)) return refused('busy');
    const asked = await this.#within(() => this.ports.liveFerrets(login.id, reporter), PORT_DEADLINE_MS).catch(
      () => undefined,
    );
    // Re-check after the await: another login's start may have taken the cap, or a start may have begun on this one.
    if (this.#blocked(login.id, generation, true) || this.options.leases.launchVersion(login.id) !== launchVersion)
      return refused('busy');
    if (asked === undefined || asked.timedOut || asked.value !== 0) return refused('others_live');
    const release = this.options.leases.tryHoldRefresh(login.id);
    if (release === undefined) return refused('busy');
    this.#refreshing.add(login.id);
    try {
      const held = this.#held;
      const entry = held?.[login.id];
      if (held === undefined || entry === undefined) return refused('busy');
      held[login.id] = { ...entry, renewNowAt: this.options.clock.nowMs() };
      // Never spend a floor skip that a restart could forget. A slow or failed save refuses without spawning.
      const saved = await this.#within(() => this.#persist(), PORT_DEADLINE_MS);
      if (saved.timedOut || !saved.value) return refused('busy');
      if (this.options.leases.launchVersion(login.id) !== launchVersion) return refused('busy');
      out.release = release;
      return undefined;
    } finally {
      if (out.release !== release) {
        this.#refreshing.delete(login.id);
        release();
      }
    }
  }

  /** The renew-now door's refresh, awaited: what it came to, in the door's closed words. */
  async #runNow(
    login: HealthLogin,
    reading: HealthReading,
    release: () => void,
    canStart: () => boolean,
  ): Promise<RenewNowAnswer> {
    const outcome = await this.#refreshToEnd(login, reading, release, canStart);
    if (outcome === 'not_owned') return { outcome: 'refused', why: 'not_owned' };
    // The re-read after the refresh may have found the login ended for good (a refused refresh token).
    if (this.#held?.[login.id]?.ended !== undefined) return { outcome: 'ended' };
    if (outcome === 'advanced') return { outcome: 'renewed' };
    if (outcome === 'unchanged') return { outcome: 'no_change' };
    // The harness could not be run, or the provider refused and the file still says alive: nothing renewed, nothing decided.
    return { outcome: 'refused', why: 'busy' };
  }

  /** Remembers a login that needs a person (not Codex) and its expiry, for asking ahead; a login with no readable expiry is forgotten. */
  #trackExpiry(login: HealthLogin, reading: HealthReading): void {
    if (isKind(login.harness, 'codex') || reading.expiresAt === undefined || reading.renewable === true)
      this.#expiring.delete(login.id);
    else this.#expiring.set(login.id, { id: login.id, harness: login.harness, expiresAt: reading.expiresAt });
  }

  /** Keeps what a renewal came to: the last result, and the back-off after one that moved nothing or failed. Name-only warning. */
  #renewed(id: string, outcome: RenewOutcome): void {
    const now = this.options.clock.nowMs();
    const held = this.#renewals.get(id) ?? { failures: 0 };
    this.#generation.set(id, (this.#generation.get(id) ?? 0) + 1);
    const moved = outcome === 'advanced';
    const failures = moved ? 0 : held.failures + 1;
    if (outcome === 'refused') this.ports.warn('the Codex renewal was refused', { login: id });
    if (outcome === 'unavailable') this.ports.warn('the Codex renewal could not be run', { login: id });
    this.#record(id, {
      ...held,
      failures,
      notBefore: moved ? undefined : now + renewalBackoffMs(failures),
      last: { at: now, result: moved ? 'renewed' : outcome === 'unchanged' ? 'no_change' : 'failed' },
    });
  }
}

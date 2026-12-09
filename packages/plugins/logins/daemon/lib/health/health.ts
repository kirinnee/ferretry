/**
 * The login health service: reads each login's OWN record on a cadence (and on a hint), keeps its sign-in counter and
 * ended level, tells Ferrets (`markLoginEnded` / `markLoginRestored`, idempotent on `loginId + signIn`), and renews an IDLE
 * Codex login before its refresh token goes stale.
 *
 * ## What decides, and what only hints
 * Only the login's own record decides that it ended (Claude's file says `loginEnded`, or a Codex refresh was refused for
 * good). A harness's screen or transcript only HINTS ({@link LoginHealth.hint}): it triggers one read, nothing more.
 *
 * ## Never blocks
 * A pass has a 45 s budget and defers the rest (round-robin from where it stopped). The file read is async through the
 * kernel's `credentials` root, size-capped. A Codex refresh is STARTED and returned from — never awaited inside the lane.
 *
 * ## Codex refresh only when nobody can race it (MEASURED/READ labels in the PR body)
 * `store: ferretry` only; the login is alive; no live ferret on it (a list that cannot be read counts as "maybe"); no start
 * under way (the launch lease); `last_refresh` older than 6 days; at most 2 refreshes machine-wide at once.
 */
import type { Clock } from '@ferretry/kernel/contract';
import type { LoginEnded, LoginHealthState, LoginView } from '../../../contract/index.ts';
import { instantFromEpochMs, milliseconds } from '@ferretry/std';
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

/** The cadence of one pass, before the one-time jitter the registration adds. */
export const HEALTH_INTERVAL_MS = 15 * 60 * 1_000;
/** One pass's total time; what is left defers to the next pass. */
export const HEALTH_BUDGET_MS = 45_000;
/** A hint reads at most once per login in this window. */
export const HINT_FLOOR_MS = 30_000;
/** A Codex login is renewed once its `last_refresh` is older than this (Codex itself renews at 8 d; its access token lives 10 d). */
export const CODEX_IDLE_REFRESH_AFTER_MS = 6 * 24 * 60 * 60 * 1_000;
/** Every step that reaches another plugin (the logins list, the roster, a mark) is given this long; a timeout is a "maybe". */
export const PORT_DEADLINE_MS = 5_000;
/** A login's own file read is given this long (the housekeeping worker's own deadline is 30 s). */
const READ_DEADLINE_MS = 25_000;
/** After a renewal that changed nothing (or failed), the same login is left alone this long. */
export const REFRESH_BACKOFF_MS = 12 * 60 * 60 * 1_000;
/** Refreshes running at once, machine-wide. */
const MAX_CONCURRENT_REFRESHES = 2;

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
}

export interface LoginHealthPorts {
  /** The logins whose store Ferretry owns (`store: ferretry`): the only ones read. */
  logins(): Promise<readonly HealthLogin[]>;
  /** ONE read of the login's own record; `undefined` when it could not be made. */
  read(id: string): Promise<HealthReading | undefined>;
  /** Live ferrets spending the login now; `undefined` when that cannot be said (then no refresh runs). */
  liveFerrets(id: string): Promise<number | undefined>;
  /** Runs the harness's own renewal for the login to its end (callers never await it inside the job). */
  refresh(id: string): Promise<void>;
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
  readonly leases: Pick<RefreshLeases, 'tryHoldRefresh' | 'launching'>;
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
  readonly #flight = new SingleFlight<boolean>();
  readonly #lastRead = new Map<string, number>();
  readonly #refreshing = new Set<string>();
  /** Logins whose mark to Ferrets is on its way (one at a time per login), and the newest one waiting behind it. */
  readonly #marking = new Set<string>();
  readonly #queuedMark = new Map<string, Effect>();
  /** When a renewal last changed nothing (or failed) on a login: the back-off's start. */
  readonly #noEffect = new Map<string, number>();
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
  peek(id: string): Pick<LoginView, 'signInCounter' | 'ended'> | undefined {
    const entry = this.#held?.[id];
    if (entry === undefined) return undefined;
    return { signInCounter: entry.signIn, ...(entry.ended === undefined ? {} : { ended: wireEnded(entry.ended) }) };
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
    await this.load();
    const started = this.options.clock.nowMs();
    const listed = await this.#within(() => this.ports.logins(), PORT_DEADLINE_MS);
    // No list in time: nothing is examined and nothing is judged removed (the next pass tries again).
    if (listed.timedOut) {
      this.ports.warn('the logins list did not answer in time; this pass read nothing');
      return { examined: 0, deferred: 0, refreshesStarted: 0 };
    }
    const logins = listed.value;
    // A login held in state and gone from the list was removed (a missed event is caught here): its counter moves up once.
    const present = new Set(logins.map(login => login.id));
    for (const [id, entry] of Object.entries(this.#held ?? {})) {
      if (!present.has(id) && entry.alive) await this.onRemoved(id);
    }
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
  }

  /** Reads one login, applies the step, and (a pass only) may start an idle Codex renewal: whether it did, and what was read. */
  async #examine(
    login: HealthLogin,
    mayRefresh: boolean,
  ): Promise<{ readonly started: boolean; readonly reading: HealthReading | undefined }> {
    const reading = await this.#readLogin(login);
    const prev = this.#held?.[login.id];
    const step = observe(prev, reading?.observation ?? { kind: 'unknown' }, this.options.clock.nowMs());
    await this.#apply(login.id, step.entry, step.changed, step.effect);
    if (!mayRefresh || reading === undefined || reading.observation.kind !== 'alive')
      return { started: false, reading };
    return { started: await this.#maybeRefresh(login, reading), reading };
  }

  /** One bounded read; a timeout or a throw reads as "could not be made". */
  async #readLogin(login: HealthLogin): Promise<HealthReading | undefined> {
    const read = await this.#within(() => this.ports.read(login.id), READ_DEADLINE_MS).catch(() => undefined);
    return read === undefined || read.timedOut ? undefined : read.value;
  }

  async #apply(id: string, entry: LoginHealthEntry, changed: boolean, effect: Effect | undefined): Promise<void> {
    if (this.#held === undefined) return;
    this.#held[id] = entry;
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

  #persist(): void {
    if (this.#unreadable) return;
    const snapshot = { ...this.#held };
    this.#saving = this.#saving
      .then(() => this.ports.store.save(snapshot))
      .catch(() => {
        this.ports.warn('the login health state could not be saved');
      });
  }

  /** Resolves once every save started so far has finished (tests, and a clean stop). */
  settled(): Promise<void> {
    return this.#saving;
  }

  async #maybeRefresh(login: HealthLogin, reading: HealthReading): Promise<boolean> {
    if (!isKind(login.harness, 'codex')) return false;
    const last = reading.lastRefreshAt;
    if (last === undefined || this.options.clock.nowMs() - last <= CODEX_IDLE_REFRESH_AFTER_MS) return false;
    if (this.#refreshing.size >= MAX_CONCURRENT_REFRESHES || this.#refreshing.has(login.id)) return false;
    if (this.options.leases.launching(login.id)) return false;
    const idle = this.#noEffect.get(login.id);
    if (idle !== undefined && this.options.clock.nowMs() - idle < REFRESH_BACKOFF_MS) return false;
    // "Maybe a ferret is on it" is a no: a roster that cannot be read, or not in time, never starts a renewal.
    const asked = await this.#within(() => this.ports.liveFerrets(login.id), PORT_DEADLINE_MS).catch(() => undefined);
    if (asked === undefined || asked.timedOut || asked.value !== 0) return false;
    // Re-check after the await: another login's start may have taken the cap, or a start may have begun on this one.
    if (this.#refreshing.size >= MAX_CONCURRENT_REFRESHES || this.#refreshing.has(login.id)) return false;
    if (this.options.leases.launching(login.id)) return false;
    const release = this.options.leases.tryHoldRefresh(login.id);
    if (release === undefined) return false;
    this.#refreshing.add(login.id);
    // START AND RETURN: the lane never waits for the harness child. When it ends, the login is read once more.
    void this.ports
      .refresh(login.id)
      .then(
        () => true,
        () => {
          this.ports.warn('the idle Codex renewal could not be run', { login: login.id });
          return false;
        },
      )
      .then(async ran => {
        this.#refreshing.delete(login.id);
        release();
        // A renewal that changed nothing (Codex renews only when it is due itself) or failed is not repeated every pass.
        const after: { reading?: HealthReading } = {};
        await this.#flight.run(login.id, async () => {
          this.#lastRead.set(login.id, this.options.clock.nowMs());
          after.reading = (await this.#examine(login, false)).reading;
          return false;
        });
        const newest = after.reading?.lastRefreshAt;
        const moved = newest !== undefined && newest > (reading.lastRefreshAt ?? 0);
        if (!ran || !moved) this.#noEffect.set(login.id, this.options.clock.nowMs());
        else this.#noEffect.delete(login.id);
      })
      .catch(() => undefined);
    return true;
  }
}

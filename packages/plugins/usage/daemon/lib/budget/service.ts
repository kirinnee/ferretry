/**
 * Spend budgets, enforced (docs/budgets.md).
 *
 * Once a minute, on its own timer — the hard limit must hold with the Warden switched off — it:
 *
 * 1. reads what this machine's sessions on every budgeted login cost this week (`SpendMeter`);
 * 2. works out where each login stands, and REPUBLISHES the fleet when the set of logins its budget holds
 *    moves — a login past its trigger is published unavailable with a reason, so nothing new starts,
 *    resumes or is revived on it, and a period that reset lifts the hold at the next tick;
 * 3. STOPS every live session on a login past its hard limit — interrupted first, then stopped with its
 *    turn saved, so it can be resumed after the reset or moved with `fy ferret move` — and tells the owner ONCE
 *    per login per period, with a ping, which ferrets it stopped and where they could go. It never moves a
 *    ferret itself. The optional `relocate` port (offer a ferret to the Warden before stopping it) is NOT wired in
 *    production: the Warden's `budget_exceeded` move setting is not active yet, so every ferret is stopped.
 *
 * IDEMPOTENT. A session already stopped is not stopped again; one that keeps running (a stop that failed)
 * is tried again next tick. Which (login, period) the owner was told about is kept in the state home, so a
 * restart never tells them twice. One tick runs at a time.
 *
 * ACROSS A RESTART. The first tick after a boot reads the whole week before it can judge anything, and a
 * fleet published in the meantime must not hand a held login back. So the holds last published are kept in
 * the state home too, and a new service starts from them (those whose reset is still ahead).
 *
 * A TICK THAT COULD NOT MEASURE A LOGIN NEVER LIFTS ITS RESTORED PAUSE. A login whose amount reads PARTIAL (a ferret on it
 * could not be read, or no reader exists yet) was judged on missing data, which reads as "nothing spent"; a pause the last
 * daemon published for it stays until a tick has measured that login completely, or its reset passes, or its budget is
 * removed from the configuration.
 *
 * DECLARED: a tick can come up to a minute after the request that crossed a limit, and a turn in flight
 * finishes its current request before the interrupt lands — so the hard limit can be overshot by that much.
 */
import { instantFromEpochMs } from '@ferretry/std';
import type { BudgetPeriod, LoginBudget, Pause } from '../../../contract/index.ts';
import { budgetStopReason } from '../../../contract/index.ts';
import type { SpendMeter } from './meter.ts';
import { hardCents } from './notice.ts';
import { staleNoticeRefs } from './notice-standing.ts';
import {
  type BudgetedLogin,
  budgetView,
  holdsKey,
  type LoginBudgetState,
  loginBudgetState,
  meterSinceMs,
} from './state.ts';

/** What the configuration says about budgets now. */
export interface BudgetConfig {
  /**
   * `false` when usage.yaml is not in effect (no file, or one that is broken and has no last good version): "no budgets" is then
   * not something the owner decided, so no notice is closed on it. Absent means known.
   */
  readonly known?: boolean;
  /** The zone written in machine.yaml, or `undefined` for the host's own. */
  readonly timeZone?: string;
  readonly logins: readonly BudgetedLogin[];
}

/** A live session on a budgeted login. */
export interface BudgetSession {
  readonly id: string;
  /** How the owner knows it: its callsign or label. */
  readonly name: string;
  readonly agent: string;
}

/** The one notice a hard limit sends. */
export interface BudgetNotice {
  /** The session the notice is raised on: the first one stopped, else the login's most recent. */
  readonly anchor: BudgetSession;
  readonly login: string;
  readonly period: BudgetPeriod;
  readonly spentUsd: number;
  readonly hardUsd: number;
  readonly resetsAtMs: number;
  readonly timeZone: string;
  readonly stopped: readonly BudgetSession[];
  /** Sessions the Warden moved to another login instead (`autoMigrate`). Absent: none were. */
  readonly relocated?: readonly BudgetSession[];
  /** Sessions it could not stop this tick: tried again at the next one. */
  readonly failed: readonly BudgetSession[];
  /** Requests in the period that have no price: the spend is then a floor, and the notice says so. Absent: none. */
  readonly unpriced?: number;
  /** Some use is not counted (a ferret not read in full): the spend is then a floor, and the notice says so. Absent: it is whole. */
  readonly partial?: true;
  /** A runtime of the same kind on a login within its budget, to suggest for `fy ferret move`, when there is one. */
  readonly alternative?: string;
}

export interface BudgetServicePorts {
  /**
   * What the configuration says now. THROWS when any part of it cannot be read (the published manifest
   * included): the tick is then skipped and the last states and holds stay, because a budget judged on
   * missing data would read as nothing spent and lift every hold.
   */
  config(): Promise<BudgetConfig>;
  /** The host's own zone, for a machine.yaml that names none. */
  hostTimeZone(): string;
  readonly meter: SpendMeter;
  nowMs(): number;
  /** Publish the fleet again, so a hold that moved reads as it is now. */
  republish(): Promise<void>;
  /** The live sessions running as any of `agents`. */
  liveSessions(agents: ReadonlySet<string>): Promise<readonly BudgetSession[]>;
  /** Interrupt a session's turn, wait for it to settle, then stop it with its turn saved. */
  stop(session: BudgetSession, reason: string): Promise<void>;
  /**
   * Offer the session to the Warden before it is stopped: answers whether it was moved to another login — then
   * there is nothing left to stop. Absent, or answering `false`, the session is stopped as always.
   */
  readonly relocate?: (session: BudgetSession, reason: string) => Promise<boolean>;
  /** The session most recently active on `agents`, to carry a notice when no ferret was running to stop. */
  recentSession(agents: ReadonlySet<string>): Promise<BudgetSession | undefined>;
  /** A runtime of the same kind as one on `login` whose login nothing holds, for the notice. */
  alternative(login: string, holds: Readonly<Record<string, Pause>>): Promise<string | undefined>;
  notify(notice: BudgetNotice): Promise<void>;
  /** The holds last published, kept so a restart starts from them; `undefined` when it cannot be kept. */
  readonly remember?: (holds: Readonly<Record<string, Pause>>) => Promise<void>;
  /**
   * The owner's OPEN limit notices (the Asks items under the `budget:` key), to close the ones whose limit no longer holds
   * (`notice-standing.ts`). Only open ones are listed: what the owner answered or dismissed is never touched. Absent: none are closed.
   */
  readonly notices?: {
    open(): Promise<readonly { readonly ref: string; readonly id: string }[]>;
    close(id: string): Promise<void>;
    /**
     * Whether what was SPENT is known whole (every ferret's record read). Absent or `false`: nothing is closed for being "no longer past
     * the limit", because a short list reads as nothing spent; what the clock and the configuration know (a reset, a changed limit) still closes.
     * (Absent is "not whole": the safe side.)
     */
    complete?(): Promise<boolean>;
  };
  /** The (login, period, period start, hard limit) keys the owner was already told about. */
  readonly told: { read(): Promise<readonly string[]>; write(keys: readonly string[]): Promise<void> };
}

/** One per hard limit: after a raise, a second hit of the NEW limit in the same period is a new notice (the date stays the third part). */
const toldKey = (login: string, period: BudgetPeriod, startMs: number, hardUsd: number): string =>
  `${login}|${period}|${instantFromEpochMs(startMs)}|${String(hardCents(hardUsd))}`;

export class BudgetService {
  #states: ReadonlyMap<string, LoginBudgetState> = new Map();
  #holds: Readonly<Record<string, Pause>> = {};
  /** The pauses read back at boot that no complete measurement has confirmed or lifted yet. */
  readonly #restored = new Map<string, Pause>();
  /** The holds last published; `undefined` until the first publish, so a restart publishes once. */
  #publishedKey: string | undefined;
  /**
   * Every notice sent by this process, as well as the record on disk: a state file that cannot be read or
   * written must not turn one notice into one a minute.
   */
  readonly #told = new Set<string>();
  /** The ferrets stopped for a (login, period) whose notice has not gone yet: kept for the next tick's notice. */
  readonly #unsent = new Map<string, readonly BudgetSession[]>();
  #running: Promise<void> | undefined;

  constructor(private readonly ports: BudgetServicePorts) {}

  /**
   * The pauses the last daemon published, read back at boot: only those whose reset is still ahead are kept, so a restart
   * does not lift a pause before the first tick has measured. Does nothing once a tick has set the holds.
   */
  restore(restored: Readonly<Record<string, Pause>>): void {
    if (this.#publishedKey !== undefined || Object.keys(this.#holds).length > 0) return;
    const now = this.ports.nowMs();
    this.#holds = Object.fromEntries(Object.entries(restored).filter(([, hold]) => hold.resetsAtMs > now));
    this.#restored.clear();
    for (const [login, hold] of Object.entries(this.#holds)) this.#restored.set(login, hold);
  }

  /** The logins their budget holds now, for a publish. */
  holds(): Readonly<Record<string, Pause>> {
    return this.#holds;
  }

  /** A login's standing, for its credentials view; `undefined` when it has no budget (or none is read yet). */
  view(login: string): LoginBudget | undefined {
    const state = this.#states.get(login);
    return state === undefined ? undefined : budgetView(state, this.ports.meter.measured);
  }

  /** One check. A second call while one runs joins it. Never rejects. */
  async tick(): Promise<void> {
    if (this.#running !== undefined) return await this.#running;
    this.#running = this.#tick()
      .catch(() => undefined)
      .finally(() => {
        this.#running = undefined;
      });
    return await this.#running;
  }

  async #tick(): Promise<void> {
    const config = await this.ports.config();
    const now = this.ports.nowMs();
    const timeZone = config.timeZone ?? this.ports.hostTimeZone();
    const agents = new Set(config.logins.flatMap(login => login.agents));
    if (config.logins.length > 0) await this.ports.meter.refresh(meterSinceMs(now, timeZone), now, agents);

    const states = new Map(
      config.logins.map(login => [
        login.id,
        loginBudgetState(
          login,
          (wanted, span) => this.ports.meter.spent(wanted, span.startMs, Math.min(span.endMs, now + 1)),
          now,
          timeZone,
          config.timeZone !== undefined,
        ),
      ]),
    );
    const holds: Record<string, Pause> = Object.fromEntries(
      [...states.values()].flatMap(state => (state.hold === undefined ? [] : [[state.id, state.hold] as const])),
    );
    for (const [login, pause] of this.#restored) {
      const state = states.get(login);
      const unmeasured = Object.values(state?.periods ?? {}).some(period => period.partial);
      const limit = state?.periods[pause.period]?.limit;
      // A limit the owner has since changed is not the one the pause was made for: the measure decides from here on.
      const sameLimit = (pause.level === 'over_hard' ? limit?.hard : limit?.trigger) === pause.limitUsd;
      if (state !== undefined && unmeasured && sameLimit && pause.resetsAtMs > now) {
        holds[login] ??= pause;
      } else {
        // Measured completely, reset, or no longer budgeted: the measure (or the configuration) decides from here on.
        this.#restored.delete(login);
      }
    }
    this.#states = states;
    this.#holds = holds;

    const key = holdsKey(holds);
    try {
      if (key !== this.#publishedKey) {
        await this.ports.remember?.(holds).catch(() => undefined);
        // Remembered only once it landed: a publish that failed is tried again next tick.
        await this.ports.republish();
        this.#publishedKey = key;
      }
    } finally {
      // THE HARD LIMIT NEVER WAITS ON THE PUBLISH. A fleet that will not publish — an unrelated runtime
      // the provisioner refuses — must not keep a login's ferrets running past their hard limit.
      for (const state of states.values()) {
        if (state.level === 'over_hard') await this.#enforce(state, holds).catch(() => undefined);
      }
    }
    // OUTSIDE the tick: a slow or stuck Asks must never hold the hard limit (the next tick would join it and stop nothing).
    this.#configKnown = config.known !== false;
    if (this.#configKnown) this.#settleLater();
  }

  /** The closing of notices that is running, if one is: only ONE at a time, and never awaited by a tick. */
  #settling: Promise<void> | undefined;
  /** Whether the last tick read a configuration in effect (a `known: false` one closes nothing). */
  #configKnown = false;

  /** Waits for the closing of notices that a tick started (tests, and a shutdown that wants it done). */
  async idle(): Promise<void> {
    await this.#settling;
  }

  #settleLater(): void {
    if (this.ports.notices === undefined || this.#settling !== undefined) return;
    this.#settling = this.#settleNotices()
      .catch(() => undefined)
      .finally(() => {
        this.#settling = undefined;
      });
  }

  /**
   * Close the owner's limit notices that are no longer true. Read from the items themselves on every tick (not from an event), so a
   * restart between the raise and the close leaves nothing open; `staleNoticeRefs` names only what it KNOWS is over.
   */
  async #settleNotices(): Promise<void> {
    const notices = this.ports.notices;
    if (notices === undefined) return;
    const open = await notices.open();
    if (open.length === 0) return;
    const whole = this.ports.meter.measured && notices.complete !== undefined && (await notices.complete());
    // Judged by what stands NOW, after the list has answered: Asks may answer minutes late, and a limit raised and hit meanwhile has a new,
    // true item in the list that the states of the tick that asked would close. And nothing is closed while no configuration is in effect.
    if (!this.#configKnown) return;
    const states = this.#states;
    const stale = new Set(
      staleNoticeRefs(
        open.map(row => row.ref),
        states,
        whole,
        this.ports.nowMs(),
      ),
    );
    for (const row of open) if (stale.has(row.ref)) await notices.close(row.id).catch(() => undefined);
  }

  /** Stop what runs on a login past its hard limit, and tell the owner once per period. */
  async #enforce(state: LoginBudgetState, holds: Readonly<Record<string, Pause>>): Promise<void> {
    const period = (['weekly', 'daily'] as const).find(name => state.periods[name]?.level === 'over_hard');
    const over = period === undefined ? undefined : state.periods[period];
    if (period === undefined || over === undefined || over.limit.hard === undefined) return;
    const live = await this.ports.liveSessions(new Set(state.agents));
    const reason = budgetStopReason(state.id, over.limit.hard, period);
    const stopped: BudgetSession[] = [];
    const failed: BudgetSession[] = [];
    const relocated: BudgetSession[] = [];
    for (const session of live) {
      const moved = (await this.ports.relocate?.(session, reason).catch(() => false)) === true;
      if (moved) {
        relocated.push(session);
        continue;
      }
      await this.ports.stop(session, reason).then(
        () => stopped.push(session),
        () => failed.push(session),
      );
    }
    const key = toldKey(state.id, period, over.span.startMs, over.limit.hard);
    if (this.#told.has(key)) return;
    const told = await this.ports.told.read().catch((): readonly string[] => []);
    if (told.includes(key)) {
      this.#told.add(key);
      return;
    }
    // What an earlier tick of this period stopped, when its notice did not go: a ferret stopped then is no longer running
    // now, and the notice (and the leads, who hear it from the event) must still name it.
    const earlier = this.#unsent.get(key) ?? [];
    stopped.unshift(...earlier.filter(before => !stopped.some(now => now.id === before.id)));
    const anchor =
      stopped[0] ??
      relocated[0] ??
      failed[0] ??
      (await this.ports.recentSession(new Set(state.agents)).catch(() => undefined));
    // No session ever ran on it here, so nobody to tell it on yet: the next tick looks again.
    if (anchor === undefined) return;
    const alternative = await this.ports.alternative(state.id, holds).catch(() => undefined);
    try {
      await this.ports.notify({
        anchor,
        login: state.id,
        period,
        spentUsd: over.spentUsd,
        hardUsd: over.limit.hard,
        resetsAtMs: over.span.endMs,
        timeZone: state.timeZone,
        ...(over.unpriced > 0 ? { unpriced: over.unpriced } : {}),
        ...(over.partial ? { partial: true as const } : {}),
        stopped,
        failed,
        ...(relocated.length === 0 ? {} : { relocated }),
        ...(alternative === undefined ? {} : { alternative }),
      });
    } catch (error) {
      this.#unsent.set(key, [...stopped]);
      throw error;
    }
    this.#unsent.delete(key);
    // Keys for periods long gone are let go, so the record stays a handful of lines.
    const recent = told.filter(entry => {
      const at = Date.parse(entry.split('|')[2] ?? '');
      return Number.isFinite(at) && at >= over.span.startMs - 14 * 86_400_000;
    });
    this.#told.add(key);
    await this.ports.told.write([...recent, key]).catch(() => undefined);
  }
}

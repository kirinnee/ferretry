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
import { BUSY, LATE, ReadFlights } from './flights.ts';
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
  /** Said once when a read of the check hangs and once when it answers again (nobody else would know). */
  readonly log?: (line: string) => void;
  /** Wait `ms` on the kernel's clock (ended early by `signal`): the time limit of every wait. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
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

/**
 * The time limit of each wait inside the step, in milliseconds of the kernel's clock. A polite stop takes at most about 12 s today (5 s
 * of grace for the session to end by itself, then two steps of 2 s each for what is left of its tree), so a stop gets 20 s. The whole step
 * ends before 58 s of the kernel's clock whatever answers (a wait is never longer than what is left of that): config 5 + measure 15, then the list of what
 * runs (15), so the stops may begin until 55 s (no new one starts after 20 s of their own part; the last ones are cut at 58 and named late; the publish
 * runs beside them), under the minute the tick runs at.
 */
const LIMITS = {
  configMs: 5_000,
  refreshMs: 15_000,
  publishMs: 10_000,
  /** No new stop of a login starts after this long; the ones not asked by then are asked next minute (and the notice waits for them). */
  startMs: 20_000,
  /** The list of what runs on ONE login: it holds only that login, and an old list is never used, so it gets more time than the others. */
  liveMs: 15_000,
  relocateMs: 3_000,
  stopMs: 20_000,
  /** A read of the told record, the last session, the alternative. */
  readMs: 5_000,
  /** Raising the notice (time zone, logins, Asks). */
  notifyMs: 20_000,
  /** The list of the owner's open limit notices (Asks pages through them). */
  noticesMs: 15_000,
} as const;

/** The step ends before this long after it began, whatever answers: the next minute never finds it still running. */
const STEP_MS = 58_000;

/** The one notice waits at most this long for the ferrets that were not asked to stop yet. */
const UNASKED_WAIT_MS = 3 * 60_000;

/** How many ferrets of one login are stopped at once: a few, not all at once. */
const STOPS_AT_ONCE = 4;

/** What a stop pass found for one hard limit, kept until its notice went. */
interface PendingNotice {
  readonly login: string;
  readonly period: BudgetPeriod;
  readonly agents: readonly string[];
  readonly spentUsd: number;
  readonly hardUsd: number;
  readonly startMs: number;
  readonly resetsAtMs: number;
  readonly timeZone: string;
  readonly unpriced: number;
  readonly partial: boolean;
  readonly stopped: readonly BudgetSession[];
  readonly failed: readonly BudgetSession[];
  /** Not asked to stop yet (the time of this login ran out first). */
  readonly unasked: readonly BudgetSession[];
  /** When this notice began to wait. */
  readonly sinceMs: number;
  readonly relocated: readonly BudgetSession[];
}

export class BudgetService {
  #states: ReadonlyMap<string, LoginBudgetState> = new Map();
  #holds: Readonly<Record<string, Pause>> = {};
  /** The pauses read back at boot that no complete measurement has confirmed or lifted yet. */
  readonly #restored = new Map<string, Pause>();
  /** The holds last published; `undefined` until the first publish, so a restart publishes once. */
  #publishedKey: string | undefined;
  /** The holds last written to the record (a hung write is tried again). */
  #rememberedKey: string | undefined;
  /** The ferrets whose stop answered late (after the minute gave up on it): named as stopped in the notice. */
  readonly #stoppedLate = new Set<string>();
  /**
   * Every notice sent by this process, as well as the record on disk: a state file that cannot be read or
   * written must not turn one notice into one a minute.
   */
  readonly #told = new Set<string>();
  /** What waits to be told, per told key: what the stops found, kept across minutes until the notice went (a ferret stopped in an earlier minute is no longer running, and is still named). */
  readonly #pending = new Map<string, PendingNotice>();
  /** Keys told and raised but not yet written into the record: written by ONE writer, never overwriting a newer record. */
  readonly #toldDirty = new Map<string, number>();
  /** The telling pass that runs outside the step, if one does. */
  #telling: Promise<void> | undefined;
  /** The waits that are late and still running, by name: never started a second time beside themselves. */
  readonly #flights = new Set<string>();
  /** The waits that only READ: one out too long is let go and asked anew (a dead read must not leave the check blind). */
  readonly #reads: ReadFlights;
  /** The ferrets a stop is still running for (a late one), with the login they run on: never stopped a second time beside it, and a login has at most a few at a time. */
  readonly #stopping = new Map<string, string>();
  /** The last configuration read: it stays while a read is late or refuses (old spend, but the limits and the clock of NOW). */
  #lastConfig: BudgetConfig | undefined;
  #running: Promise<void> | undefined;

  constructor(private readonly ports: BudgetServicePorts) {
    this.#reads = new ReadFlights(
      { nowMs: () => ports.nowMs(), sleep: (ms, signal) => ports.sleep(ms, signal) },
      ports.log,
    );
  }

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
    const startedMs = this.ports.nowMs();
    // CONFIG. A configuration that is late or refuses is not "no budgets": the LAST limits read stay (and nothing is closed on them).
    const read = await this.#reads
      .read('config', async () => await this.ports.config(), LIMITS.configMs, true)
      .catch((): typeof LATE => LATE);
    const fresh = read === LATE || read === BUSY ? undefined : read;
    if (fresh !== undefined) this.#lastConfig = fresh;
    const config = fresh ?? this.#lastConfig;
    // Nothing was ever read: there is nothing to judge a spend against (a restored pause, if any, still holds).
    if (config === undefined) return;
    const now = this.ports.nowMs();
    const timeZone = config.timeZone ?? this.ports.hostTimeZone();
    const agents = new Set(config.logins.flatMap(login => login.agents));
    // THE MEASURE. A late or failed one is NOT "nothing spent": what was measured before stays (the spend), and the limits and the clock
    // are those of NOW. It is never started a second time beside one that still runs (the meter is not made for two at once).
    if (config.logins.length > 0)
      await this.#once(
        'refresh',
        async () => await this.ports.meter.refresh(meterSinceMs(now, timeZone), now, agents),
        LIMITS.refreshMs,
      ).catch(() => undefined);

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
    this.#configKnown = fresh !== undefined && fresh.known !== false;

    // THE HARD LIMIT NEVER WAITS ON ANYTHING ELSE. The stops of every login past its hard limit run beside each other and beside the
    // publish of the holds (a fleet that will not publish must not keep a login's ferrets running past their limit), each wait with its own
    // limit. Telling the owner comes AFTER and outside this step; it never holds the next minute.
    await Promise.all([
      this.#publish(holds).catch(() => undefined),
      this.#enforceAll(states, startedMs + STEP_MS).catch(() => undefined),
    ]);
    this.#tellLater();
    if (this.#configKnown) this.#settleLater();
  }

  /**
   * Remember and publish the holds: two waits beside each other, each within its limit and never started twice. A publish that is late is
   * looked at again next minute; a remember that hangs never keeps the publish from going out (the held login is published unavailable).
   */
  async #publish(holds: Readonly<Record<string, Pause>>): Promise<void> {
    const key = holdsKey(holds);
    if (key === this.#publishedKey && key === this.#rememberedKey) return;
    const [remembered, published] = await Promise.all([
      key === this.#rememberedKey
        ? Promise.resolve(undefined)
        : this.#once(
            'remember',
            async () => await this.ports.remember?.(holds).catch(() => undefined),
            LIMITS.publishMs,
          ).catch(() => undefined),
      key === this.#publishedKey
        ? Promise.resolve(undefined)
        : this.#once('republish', async () => await this.ports.republish(), LIMITS.publishMs).catch(
            (): typeof LATE => LATE,
          ),
    ]);
    // Kept only once it landed (a failed remember is let go as before: the record is best effort); a late or failed publish is tried again.
    if (key !== this.#rememberedKey && remembered !== LATE && remembered !== BUSY) this.#rememberedKey = key;
    if (key !== this.#publishedKey && published !== LATE && published !== BUSY) this.#publishedKey = key;
  }

  /**
   * Run one wait with its time limit, ONE AT A TIME per `key`: while an earlier call under the same key still runs (it was late), no
   * second one is started (`BUSY`), and a late answer is dropped. A rejection throws to the caller.
   */
  async #once<T>(key: string, make: () => Promise<T>, ms: number): Promise<T | typeof LATE | typeof BUSY> {
    if (this.#flights.has(key)) return BUSY;
    this.#flights.add(key);
    const work = make();
    work
      .finally(() => {
        this.#flights.delete(key);
      })
      .catch(() => undefined);
    return await this.#within(work, ms);
  }

  /** The answer of `work`, or `LATE` once `ms` of the kernel's clock have passed (the work goes on and its answer is dropped). */
  async #within<T>(work: Promise<T>, ms: number): Promise<T | typeof LATE> {
    const cancel = new AbortController();
    try {
      const late = this.ports.sleep(ms, cancel.signal).then((): typeof LATE => LATE);
      return await Promise.race([work, late]);
    } finally {
      cancel.abort();
    }
  }

  /** Stop what runs on EVERY login past its hard limit, the logins beside each other (one that is slow never holds another). */
  async #enforceAll(states: ReadonlyMap<string, LoginBudgetState>, stepEndMs: number): Promise<void> {
    const over = [...states.values()].filter(state => state.level === 'over_hard');
    // What waits to be told for a limit that no login is past any more is let go (the closing of notices takes care of an item).
    const standing = new Set<string>();
    await Promise.all(over.map(async state => await this.#enforce(state, standing, stepEndMs).catch(() => undefined)));
    for (const key of this.#pending.keys()) if (!standing.has(key)) this.#pending.delete(key);
  }

  /** Whether what was SPENT is known whole: measured at least once and every ferret's record read; a wait that is late or fails is "not whole". */
  async #whole(notices: NonNullable<BudgetServicePorts['notices']>): Promise<boolean> {
    if (!this.ports.meter.measured || notices.complete === undefined) return false;
    const asked = await this.#reads
      .read('notices.complete', async () => await notices.complete?.(), LIMITS.readMs)
      .catch(() => false);
    return asked === true;
  }

  /**
   * Stop what runs on one login past its hard limit, and keep what the owner is to be told for the telling pass. A few stops at a time; a
   * stop that is late counts as failed for this minute and is looked at again next minute; the ferret that is being stopped is never asked
   * to stop a second time beside it.
   */
  async #enforce(state: LoginBudgetState, standing: Set<string>, stepEndMs: number): Promise<void> {
    const period = (['weekly', 'daily'] as const).find(name => state.periods[name]?.level === 'over_hard');
    const over = period === undefined ? undefined : state.periods[period];
    if (period === undefined || over === undefined || over.limit.hard === undefined) return;
    standing.add(toldKey(state.id, period, over.span.startMs, over.limit.hard));
    // Every wait is cut to what is left of the step, so the step ends in time whatever answers.
    const left = (ms: number): number => Math.max(1, Math.min(ms, stepEndMs - this.ports.nowMs()));
    const live = await this.#reads.read(
      `live:${state.id}`,
      async () => await this.ports.liveSessions(new Set(state.agents)),
      left(LIMITS.liveMs),
    );
    // The list of what runs on THIS login did not come in time: nothing is known to stop on it this minute (the other logins go on); the next one looks again.
    if (live === LATE || live === BUSY) return;
    const until = this.ports.nowMs() + LIMITS.startMs;
    const reason = budgetStopReason(state.id, over.limit.hard, period);
    const stopped: BudgetSession[] = [];
    const failed: BudgetSession[] = [];
    const relocated: BudgetSession[] = [];
    /** Not asked at all this minute (this login's time ran out first): not told as "could not stop" until it has been asked. */
    const unasked: BudgetSession[] = [];
    /** Whether the stop did not answer in time (the worker that asked it then steps back). */
    const one = async (session: BudgetSession): Promise<boolean> => {
      const moved =
        this.ports.relocate === undefined
          ? false
          : (await this.#within(this.ports.relocate(session, reason), left(LIMITS.relocateMs)).catch(() => false)) ===
            true;
      if (moved) {
        relocated.push(session);
        return false;
      }
      // Past the time this login has: not asked this minute, asked next minute (and not told as "could not be stopped" before it was).
      if (this.ports.nowMs() >= until) {
        unasked.push(session);
        return false;
      }
      // Still being stopped by an earlier minute's call: asked already, not stopped yet.
      if (this.#stopping.has(session.id)) {
        failed.push(session);
        return false;
      }
      this.#stopping.set(session.id, state.id);
      const work = this.ports.stop(session, reason);
      work
        .then(() => {
          // Kept only while a notice still waits that names it as not stopped yet.
          if ([...this.#pending.values()].some(waiting => waiting.failed.some(entry => entry.id === session.id)))
            this.#stoppedLate.add(session.id);
        })
        .catch(() => undefined)
        .finally(() => {
          this.#stopping.delete(session.id);
        });
      const answer = await this.#within(
        work.then(() => true as const),
        left(LIMITS.stopMs),
      ).catch(() => false as const);
      (answer === true ? stopped : failed).push(session);
      return answer === LATE;
    };
    const queue = [...live];
    // A few at a time, MINUS the stops of this login that never ended (they keep their place), but never fewer than one: the ones that hang
    // must not take every worker, and no worker gives up the ferrets it has not asked.
    const hung = [...this.#stopping.values()].filter(login => login === state.id).length;
    const workers = Math.max(1, STOPS_AT_ONCE - hung);
    let active = Math.min(workers, queue.length);
    await Promise.all(
      Array.from({ length: active }, async () => {
        for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
          // A worker whose stop did not answer steps back (that stop keeps its place), unless it is the last one: the check never stops asking.
          if ((await one(next)) && active > 1) {
            active -= 1;
            return;
          }
        }
      }),
    );
    // What no worker reached was not asked: it is asked next minute, and the notice waits for it.
    unasked.push(...queue);
    const key = toldKey(state.id, period, over.span.startMs, over.limit.hard);
    if (this.#told.has(key)) return;
    // What this minute stopped joins what earlier minutes stopped before the notice went: a ferret stopped then is no longer running now,
    // and the notice (and the leads, who hear it from the event) must still name it.
    const before = this.#pending.get(key);
    const lateDone = (before?.failed ?? []).filter(
      old => this.#stoppedLate.has(old.id) && !live.some(now => now.id === old.id),
    );
    const merged = [...(before?.stopped ?? []), ...lateDone, ...stopped].filter(
      (session, at, all) => all.findIndex(other => other.id === session.id) === at,
    );
    this.#pending.set(key, {
      login: state.id,
      period,
      agents: state.agents,
      spentUsd: over.spentUsd,
      hardUsd: over.limit.hard,
      startMs: over.span.startMs,
      resetsAtMs: over.span.endMs,
      timeZone: state.timeZone,
      unpriced: over.unpriced,
      partial: over.partial,
      stopped: merged,
      failed: failed.filter(session => !merged.some(done => done.id === session.id)),
      unasked,
      sinceMs: before?.sinceMs ?? this.ports.nowMs(),
      relocated: [
        ...(before?.relocated ?? []),
        ...relocated.filter(now => !(before?.relocated ?? []).some(old => old.id === now.id)),
      ],
    });
  }

  /** Waits for the closing and the telling that a tick started (tests, and a shutdown that wants them done). */
  async idle(): Promise<void> {
    await Promise.all([this.#settling, this.#telling]);
  }

  /** The telling of the owner: AFTER and outside the step, ONE at a time, every wait with its own limit. */
  #tellLater(): void {
    if (this.#telling !== undefined || (this.#pending.size === 0 && this.#toldDirty.size === 0)) return;
    this.#telling = this.#tellPass()
      .catch(() => undefined)
      .finally(() => {
        this.#telling = undefined;
      });
  }

  async #tellPass(): Promise<void> {
    for (const key of [...this.#pending.keys()]) {
      // A notice that landed late while an earlier one was being told is no longer waiting.
      const pending = this.#pending.get(key);
      if (pending !== undefined) await this.#tellOne(key, pending).catch(() => undefined);
    }
    await this.#flushTold().catch(() => undefined);
  }

  async #tellOne(key: string, pending: PendingNotice): Promise<void> {
    const read = await this.#reads.read(
      'told.read',
      async () => await this.ports.told.read().catch((): readonly string[] => []),
      LIMITS.readMs,
      // Kept: only this process writes the record and #told holds what it told itself, so a late answer of it is safe to use next minute.
      true,
    );
    // The record did not answer: not told is not known either, so nothing is raised this minute (the next one looks again).
    if (read === LATE || read === BUSY) return;
    if (read.includes(key)) {
      this.#told.add(key);
      this.#pending.delete(key);
      return;
    }
    // The one notice goes when every ferret has been asked once, or after 3 minutes at the latest (then the ones not asked count as not stopped yet).
    if (pending.unasked.length > 0 && this.ports.nowMs() - pending.sinceMs < UNASKED_WAIT_MS) return;
    const stopped = [...pending.stopped, ...pending.failed.filter(session => this.#stoppedLate.has(session.id))];
    const failed = [...pending.failed.filter(session => !this.#stoppedLate.has(session.id)), ...pending.unasked];
    const sessions = new Set(pending.agents);
    const anchor =
      stopped[0] ??
      pending.relocated[0] ??
      failed[0] ??
      (await this.#answer(`recent:${pending.login}`, async () => await this.ports.recentSession(sessions)));
    // No session ever ran on it here, so nobody to tell it on yet: the next minute looks again.
    if (anchor === undefined) return;
    const alternative = await this.#answer(
      `alternative:${pending.login}`,
      async () => await this.ports.alternative(pending.login, this.#holds),
    );
    // The raise is its own wait: ONE at a time per notice, and its success counts even when it lands after this minute gave up on it (its
    // late answer is the notice told; a second one would be raised, and the Warden's event sent, twice).
    const sentOnce = (): void => {
      this.#pending.delete(key);
      this.#told.add(key);
      this.#toldDirty.set(key, pending.startMs);
      for (const session of [...pending.stopped, ...pending.failed]) this.#stoppedLate.delete(session.id);
    };
    await this.#once(
      `notify:${key}`,
      async () => {
        await this.ports.notify({
          anchor,
          login: pending.login,
          period: pending.period,
          spentUsd: pending.spentUsd,
          hardUsd: pending.hardUsd,
          resetsAtMs: pending.resetsAtMs,
          timeZone: pending.timeZone,
          ...(pending.unpriced > 0 ? { unpriced: pending.unpriced } : {}),
          ...(pending.partial ? { partial: true as const } : {}),
          stopped,
          failed,
          ...(pending.relocated.length === 0 ? {} : { relocated: pending.relocated }),
          ...(alternative === undefined ? {} : { alternative }),
        });
        sentOnce();
      },
      LIMITS.notifyMs,
    ).catch(() => undefined);
    // A raise that failed, is late or is still running is tried again next minute (the same request id and key: never a second item).
  }

  /** One answer within the limit of a read, one at a time per name; `undefined` when it is late, still out or failed. */
  async #answer<T>(key: string, work: () => Promise<T | undefined>): Promise<T | undefined> {
    const answer = await this.#reads.read(key, async () => await work().catch(() => undefined), LIMITS.readMs, true);
    return answer === LATE || answer === BUSY ? undefined : answer;
  }

  /** Write the keys told so far into the record, ONE writer at a time, never reset (the 14-day clean-up stays). */
  async #flushTold(): Promise<void> {
    if (this.#toldDirty.size === 0) return;
    const keys = [...this.#toldDirty];
    const wrote = await this.#once(
      'told-write',
      async () => {
        const told = await this.ports.told.read().catch((): readonly string[] => []);
        const oldest = Math.min(...keys.map(([, startMs]) => startMs));
        const recent = told.filter(entry => {
          const at = Date.parse(entry.split('|')[2] ?? '');
          return Number.isFinite(at) && at >= oldest - 14 * 86_400_000;
        });
        await this.ports.told.write([...recent, ...keys.map(([key]) => key).filter(key => !recent.includes(key))]);
      },
      LIMITS.readMs * 2,
    ).catch((): typeof LATE => LATE);
    if (wrote !== LATE && wrote !== BUSY) for (const [key] of keys) this.#toldDirty.delete(key);
  }

  /** The closing of notices that is running, if one is: only ONE at a time, and never awaited by a tick. */
  #settling: Promise<void> | undefined;
  /** Whether the last tick read a configuration in effect (a `known: false` one closes nothing). */
  #configKnown = false;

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
    // THE ITEM FIRST, THEN THE CLOSING of old ones: a notice that is being raised is raised before the list is read.
    await this.#telling;
    // Every wait of the closing has its limit too, and one at a time: a list or a close that never answers ends THIS pass for good (the next
    // minute looks again), and never holds the telling or the hard limit (this runs outside the step).
    const listed = await this.#reads.read('notices.open', async () => await notices.open(), LIMITS.noticesMs);
    if (listed === LATE || listed === BUSY || listed.length === 0) return;
    const open = listed;
    const whole = await this.#whole(notices);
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
    for (const row of open) {
      if (!stale.has(row.ref)) continue;
      // One that is late is left for the next minute; the rest of this pass goes on.
      await this.#once(`notices.close:${row.id}`, async () => await notices.close(row.id), LIMITS.readMs).catch(
        () => undefined,
      );
    }
  }
}

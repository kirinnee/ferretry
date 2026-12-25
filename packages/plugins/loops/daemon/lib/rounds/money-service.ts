/** One money door. Admissions serialize on facts, never while stopping a ferret's lifecycle queue. */
import { cannotEndWords } from '../../../contract/ferret-words.ts';
import type { FerretId, FerretsApi, FerretSummary } from '@ferretry/core-ferrets/contract';
import type { LoopMoneyRefusal, LoopStartInput, LoopStartAnswer } from '@ferretry/core-ferrets/contract';
import { budgetSpan, type UsageApi } from '@ferretry/plugin-usage/contract';
import { runMoneyLimits, type EffectiveLimits, type MoneyRunLimits } from '../../../contract/effective.ts';
import { ROUND_TIMES, type RoundRunRow } from '../../../contract/round-run.ts';
import {
  decideMoney,
  SETTINGS_UNAVAILABLE,
  MONEY_UNKNOWN_GRACE_MS,
  type MoneyDecision,
  type MoneyRun,
  type MoneyInput,
  type MoneySession,
  USAGE_UNAVAILABLE,
} from './money.ts';
import { bounded } from '../bounded.ts';
import { moneySource, type MoneyMember } from './money-source.ts';
import type { MoneyStore, MoneyStop, MoneyMemberRow } from './money-store.ts';
import type { RunStore } from './run-store.ts';
import type { TaskFacts } from './ports.ts';
import { ApiError } from '@ferretry/kernel/contract';
import type { MoneyConsent, MoneySnapshot } from '../../../contract/money.ts';
import type { MoneyNext } from '../../../contract/money-words.ts';
import { moneyHoldSentence, SPEC_MONEY_RECOVERY } from './money-words.ts';
import { LoopsStoreError } from '../store.ts';
import { BLIND_STOP_SENTENCE, BlindWatch, blindKey, type BlindItem, type KnownRun } from './money-blind.ts';
import { moneySettingsCardSentence } from '../../../contract/money-words.ts';

export interface RoundMoney {
  check(run: RoundRunRow, start: boolean, intent?: string): Promise<MoneyDecision>;
  tick(): Promise<void>;
  start<T>(facts: TaskFacts, work: (limits?: EffectiveLimits) => Promise<T>): Promise<T>;
}

export interface MoneyServiceDeps {
  /**
   * The name of the settings file that cannot be read with NO earlier good version (so the limits are unknown, never the usual amounts):
   * the machine's file, or the project's when `project` is given. `undefined`: all read, or no file at all (the usual amounts then).
   */
  readonly settingsProblem?: (project?: string) => string | undefined;
  /** Every such file of the projects the look knows. */
  readonly settingsProblems?: (projects: readonly string[]) => readonly string[];
  /** ONE item per file: raised while it cannot be read, closed by itself when it can. */
  readonly settingsItem?: (files: readonly string[]) => Promise<void>;
  readonly home?: string;
  readonly store: MoneyStore;
  readonly runs: RunStore;
  readonly ferrets: FerretsApi;
  readonly usage: () => UsageApi | undefined;
  readonly facts: (task: string) => Promise<TaskFacts | undefined>;
  readonly limits: (facts: Pick<TaskFacts, 'project' | 'specMarkdown' | 'ownerMoneyApproved'>) => EffectiveLimits;
  readonly nowMs: () => number;
  readonly after: (ms: number, fire: () => void) => () => void;
  readonly hostTimeZone: () => string;
  readonly stopRun: (run: RoundRunRow, sentence: string) => Promise<void>;
  readonly tell: (stops: readonly MoneyStop[]) => Promise<void>;
  readonly warn: (what: string, detail: Readonly<Record<string, string>>) => void;
  /** Raises an item from memory when Loops cannot save (money-blind.ts); absent in a daemon without Asks. */
  readonly raise?: (item: BlindItem) => Promise<void>;
}

/** Time between two looks counts at most this long: a sleeping computer is not time Ferretry watched (docs/loops-money.md). */
const MAX_LOOK_MS = 30_000;
/** Two looks are at least this far apart (the money job looks every 15 s): asks of the door in between are not looks. */
const MONEY_LOOK_GAP_MS = 10_000;

const same = (a: MoneyRun, b: Pick<MoneyRun, 'task' | 'generation'>): boolean =>
  a.task === b.task && a.generation === b.generation;
/** `target` with the named read methods bounded; every other member passes through untouched. */
function guarded<T extends object>(
  target: T,
  methods: readonly string[],
  bound: <R>(what: string, work: () => Promise<R>) => Promise<R>,
): T {
  return new Proxy(target, {
    get: (object, property) => {
      const value: unknown = Reflect.get(object, property, object);
      if (typeof value !== 'function') return value;
      const call = value as (...args: readonly unknown[]) => Promise<unknown>;
      return methods.includes(String(property))
        ? (...args: readonly unknown[]) =>
            bound(String(property), async () => await (Reflect.apply(call, object, args) as Promise<unknown>))
        : call.bind(object);
    },
  });
}

const refused = (sentence: string, refusal: LoopMoneyRefusal = { kind: 'needs-yes' }): MoneyDecision => ({
  kind: 'refuse',
  sentence,
  unknownForMs: 0,
  refusal,
});

interface MoneyReading {
  readonly day: MoneyInput['day'];
  readonly zone?: string;
  readonly sessions: readonly MoneySession[];
  readonly runs: readonly MoneyRun[];
}

/** How long a start just under a limit waits for a member that still lives: one role time. */
const MONEY_LIVE_WAIT_MS = ROUND_TIMES.reviewMs;

/** How long a call to another plugin (Usage, Ferrets, the Board) may take inside a look: no answer reads as "unread" for that run only. */
const READ_BOUND_MS = 5_000;

/** One run whose own check or save fails for this long, while the other runs are fine, gets its own stop. */
const FAILING_RUN_MS = 5 * 60_000;

/** One call of tick() waits for its look at most this long (less than the job's 15 s beat); the look goes on by itself. */
const TICK_WAIT_MS = 10_000;

/** A look that is not finished after this long is given up and the next begins: longer than the longest honest look, one number. */
const LOOK_GIVE_UP_MS = 60_000;

/** How long one step may hold the money lane while it does not answer. */
const LANE_HOLD_MS = 15_000;
/** How long one settlement may hang before a new one of the same key is let in. */
const SETTLEMENT_STUCK_MS = 5 * 60_000;

export class MoneyService implements RoundMoney {
  #tail: Promise<unknown> = Promise.resolve();
  /** Per run: the beat total (see `beat`) when its spend was last unknown. */
  readonly #lastUnknownObservation = new Map<string, number>();
  #beatTotal = 0;
  /** The first look after the start asks Ferrets what an earlier blind watch stopped; later looks never do (ordinary work is not a blind stop). */
  #scanned = false;
  /** The last good look: in memory (the database cannot be asked while blind) and as last written (at most once a minute). */
  #goodLookAt: number | undefined;
  #goodLookWrittenAt: number | undefined;
  /** What the first look after the start found stored: read BEFORE this start writes its own. */
  #storedGoodLook: number | undefined;
  /** The last thing a look could not do: the item says what the database said (a full disk, a file of another version), not "restart". */
  #lastFailure: unknown;
  /** Runs whose own check or save fails look after look: the beat total at their first failure. One bad run never blinds the others. */
  readonly #runFailing = new Map<string, number>();
  readonly #runFailStopped = new Set<string>();
  #lastBeatAt: number | undefined;
  #current: { readonly startedAt: number; abandoned: boolean; promise: Promise<void> } | undefined;
  /** Looks in a row that found a figure of the run's own task old, and when the last one was counted (a look is every 15 s: door asks in between do not count). */
  readonly #staleLooks = new Map<string, { count: number; at: number }>();
  readonly #lastClosingObservation = new Map<string, number>();
  /** Members whose ferret record cannot be read: observed minutes so far and the last look (today's clock, a look counts at most 30 s). */
  readonly #unreadableMembers = new Map<string, { ms: number; at: number }>();
  /** What the last look at the records found: these open members' records cannot be read. Kept, so that settling asks no record once more. */
  readonly #recordUnread = new Set<string>();
  /** One warning a minute per unreadable ferret (the look is every 15 s). */
  readonly #unreadableWarned = new Map<string, number>();

  readonly #inFlight = new Set<string>();
  readonly #foreignTold = new Set<string>();
  readonly #settlements = new Map<string, { work: Promise<void>; warnedAt: number; startedAt: number }>();
  /** When a run first waited for a living member just under a limit (`MONEY_LIVE_WAIT_MS`). */
  /** When the wait just under a limit began, and for WHICH seat: another seat's first refusal begins its own 45 minutes. */
  readonly #tightSince = new Map<string, { readonly seat: string | undefined; readonly since: number }>();
  readonly #source;
  #seeded = false;
  #repairBatch: readonly Promise<void>[] = [];
  readonly #known = new Map<string, KnownRun>();
  readonly #blind: BlindWatch;

  private readonly deps: MoneyServiceDeps;

  constructor(given: MoneyServiceDeps) {
    // Every READ from another plugin is bounded: a read that never answers (a file per ferret, the roster, Usage) reads as the throw it
    // gives today (unreadable, no zone, unread for that ferret), so it can count toward the five minutes but never end the look.
    // Our own store stays without a bound (one worker, in order: a slow write delays the look and loses nothing).
    const bound = <R>(what: string, work: () => Promise<R>): Promise<R> =>
      bounded(given.after, READ_BOUND_MS, what, work);
    // A view over the given deps (never a copy: what the host or a test sets on them later is still seen), with the reads guarded.
    const ferrets = new WeakMap<object, FerretsApi>();
    this.deps = new Proxy(given, {
      get: (target, property) => {
        if (property === 'ferrets') {
          const real = target.ferrets;
          let wrapped = ferrets.get(real);
          if (wrapped === undefined) {
            wrapped = guarded(
              real,
              ['get', 'list', 'rosterComplete', 'unreadableRecords', 'neverLaunched', 'handle', 'reading'],
              bound,
            );
            ferrets.set(real, wrapped);
          }
          return wrapped;
        }
        if (property === 'usage')
          return () => {
            const usage = target.usage();
            return usage === undefined ? undefined : guarded(usage, ['budgets', 'sessionSpend'], bound);
          };
        return Reflect.get(target, property, target) as unknown;
      },
    });
    const deps = this.deps;
    this.#blind = new BlindWatch({
      nowMs: () => deps.nowMs(),
      ferrets: deps.ferrets,
      after: (ms, fire) => deps.after(ms, fire),
      stopRun: async (run, sentence) => await deps.stopRun(run, sentence),
      // Read at the time of the call: what a host or a test sets on the deps later is still seen.
      raise: async item => {
        if (given.raise === undefined) throw new Error('no way to raise an item is wired');
        await given.raise(item);
      },
      warn: (what, detail) => deps.warn(what, detail),
    });
    this.#source = moneySource({
      nowMs: () => deps.nowMs(),
      usage: deps.usage,
      rememberFinal: (member, micros) => deps.store.final(member, micros),
      // Bounded like every other read of the look: one agent file that hangs reads as unread for THAT member, never as a look that never ends.
      innerAgents: async (ferret, sinceMs) =>
        await bound(
          'innerAgents',
          async () => await (await deps.ferrets.reading?.(ferret as FerretId))?.innerAgents?.(sinceMs),
        ),
    });
  }

  /**
   * One lane for everything that decides money. A piece of work that never answers (a slow disk, a start waiting on a ferret) holds the
   * lane for at most `LANE_HOLD_MS`: then it is said and the lane goes on, so the look at every other run is never stuck behind it.
   * The work itself is not cancelled.
   */
  private async one<T>(work: () => Promise<T>): Promise<T> {
    const result = this.#tail.then(work, work);
    this.#tail = new Promise<void>(release => {
      const cancel = this.deps.after(LANE_HOLD_MS, () => {
        this.deps.warn('a money step did not answer; the next one goes on without waiting for it', {});
        release();
      });
      const done = () => {
        cancel();
        release();
      };
      result.then(done, done);
    });
    return await result;
  }

  /** The run record is written under this same money queue, so two runs cannot both take the final day slot. */
  async start<T>(facts: TaskFacts, work: (limits?: EffectiveLimits) => Promise<T>): Promise<T> {
    return await this.one(async () => {
      await this.seed();
      const old = await this.deps.runs.get(facts.task);
      if (old?.state === 'active') {
        const current = await this.checkLocked(old, false, 'lead', facts);
        if (current.kind !== 'allow')
          throw new ApiError(409, current.sentence, 'money_refused', undefined, { money: current.refusal });
        return await work();
      }
      const held = old === undefined ? undefined : await this.deps.store.run(old.task, old.generation);
      if (held?.stopKey !== null && held?.stopKey !== undefined)
        throw new ApiError(
          409,
          moneyHoldSentence((await this.deps.store.stops()).find(stop => stop.key === held.stopKey)),
          'money_refused',
          undefined,
          { money: { kind: 'needs-yes' } },
        );
      if (old !== undefined) await this.deps.store.finish(old);
      const run: RoundRunRow = {
        task: facts.task,
        project: facts.project,
        generation: (old?.generation ?? 0) + 1,
        startedAt: this.deps.nowMs(),
        endedAt: null,
        state: 'active',
        reason: null,
        lead: '',
        // Only identity and time are read by checkLocked; this is never stored or launched.
        config: old?.config ?? { folder: '/unused', runtimes: { builder: 'unused', reviewers: ['other'] } },
      };
      const decision = await this.checkLocked(run, true, 'rounds', facts, undefined, false);
      if (decision.kind !== 'allow')
        throw new ApiError(409, `${decision.sentence}${decision.byHand ?? ''}`, 'money_refused', undefined, {
          money: decision.refusal,
        });
      const result = await work(this.deps.limits(facts));
      const stored = await this.deps.runs.get(facts.task);
      if (stored !== undefined)
        await this.deps.store.rememberRun(stored, facts.specDigest, facts.specVersion, this.deps.limits(facts));
      return result;
    });
  }

  async check(run: RoundRunRow, start: boolean, intent?: string): Promise<MoneyDecision> {
    return await this.one(async () => {
      await this.seed();
      const pending =
        intent === undefined
          ? undefined
          : (await this.members(null, [run])).find(
              member => member.unlaunched && member.intent === intent && same(member, run),
            );
      return await this.checkLocked(run, start, 'lead', undefined, pending?.id, true, undefined, start, intent);
    });
  }

  private async seed(): Promise<void> {
    if (this.#seeded) return;
    await this.deps.store.backfill();
    this.#seeded = true;
  }

  private async zone(): Promise<string | undefined> {
    try {
      const usage = this.deps.usage();
      if (usage === undefined) return undefined;
      // Same configured zone and host fallback as Usage's login-budget service, never the device's display zone.
      return (await usage.budgets()).timeZone ?? this.deps.hostTimeZone();
    } catch {
      return undefined;
    }
  }

  private async members(dayStart: number | null, runs: readonly MoneyRun[]): Promise<readonly MoneyMember[]> {
    const members = await this.deps.store.members(dayStart, runs);
    const complete = (await this.deps.ferrets.rosterComplete?.().catch(() => false)) === true;
    // The ids whose OWN record the load could not read. `rosterComplete` is one answer for the whole computer: one damaged ferret anywhere
    // makes it false for everybody, so it never says that THIS member's record is the damaged one. `undefined` = nobody knows (still loading).
    const unreadRecords = await this.deps.ferrets.unreadableRecords?.().catch(() => undefined);
    // Once the load has settled the list is the truth for every id that is NOT among the unreadable ones (a port that cannot say: the old rule).
    const roster =
      complete || unreadRecords !== undefined ? await this.deps.ferrets.list().catch(() => undefined) : undefined;
    // Ferrets is asked about every open member SIDE BY SIDE, before the loop (each read has its own 5 s bound, so twelve members on a slow
    // disk cost five seconds, not a minute); the loop below only decides. Reads of the same record's launch proof start as soon as it is found.
    const reads = new Map(
      members
        .filter(member => !member.closed)
        .map(member => [
          member.id,
          this.deps.ferrets.get(member.id as FerretId).then(
            (record): { readonly record: FerretSummary | undefined; readonly problem: boolean } => ({
              record,
              problem: false,
            }),
            (): { readonly record: FerretSummary | undefined; readonly problem: boolean } => ({
              record: undefined,
              problem: true,
            }),
          ),
        ]),
    );
    const launchProofs = new Map<string, Promise<boolean>>();
    await Promise.all(
      [...reads.values()].map(async read => {
        const { record } = await read;
        if (record !== undefined && !launchProofs.has(record.id))
          launchProofs.set(record.id, this.neverLaunched(record));
      }),
    );
    // The call names, for the sentences that name a ferret to a person or a lead: the roster (when it is complete) and every record read.
    const names = new Map<string, string>();
    const named = (name: unknown): name is string => typeof name === 'string' && name.trim() !== '';
    for (const each of roster ?? []) if (named(each.name)) names.set(each.id, each.name);
    for (const [id, read] of reads) {
      const { record } = await read;
      if (record !== undefined && named(record.name)) names.set(id, record.name);
    }
    const out: MoneyMember[] = [];
    for (const member of members) {
      if (member.closed) {
        out.push(member);
        continue;
      }
      const history = await this.deps.store.run(member.task, member.generation);
      if (history?.endedAt !== null && history?.endedAt !== undefined && history.stopKey === null) {
        if (member.endedAt === null) await this.deps.store.ended(member, history.endedAt);
        out.push({ ...member, endedAt: history.endedAt, live: false });
        continue;
      }
      const read = await reads.get(member.id);
      const found = read?.record;
      // A damaged record does not throw: Ferrets leaves it out, and names its id among the records it could not read. Only THAT id is blamed;
      // a seat that is only saved, a launch that waits and a member that was cleaned away have no record either, and are not damaged.
      const leftOut = read?.record === undefined && unreadRecords?.has(member.id) === true;
      const readProblem: string | undefined =
        read?.problem === true || leftOut ? 'This ferret’s state could not be read.' : undefined;
      // What this look found, kept: settling asks no record once more.
      if (readProblem === undefined) this.#recordUnread.delete(member.id);
      else this.#recordUnread.add(member.id);
      if (found === undefined) {
        const absent = readProblem === undefined && roster !== undefined && !roster.some(each => each.id === member.id);
        const intended =
          member.pending === 1 && member.intent !== null && (await this.deps.store.intentExists(member.intent, true));
        if (absent && intended && member.endedAt === null) {
          out.push({ ...member, unlaunched: true });
          continue;
        }
        // A lost helper admission has no intent and no process after a restart. A root's intent remains its owner.
        if (
          absent &&
          member.pending === 1 &&
          member.endedAt === null &&
          !this.#inFlight.has(member.id) &&
          (member.intent === null || !(await this.deps.store.intentExists(member.intent)))
        ) {
          await this.deps.store.release(member.id, member);
          continue;
        }
        if (absent && !intended && !this.#inFlight.has(member.id) && member.endedAt === null) {
          await this.deps.store.ended(member, this.deps.nowMs());
          out.push({ ...member, endedAt: this.deps.nowMs(), live: false });
          continue;
        }
        out.push({ ...member, ...(readProblem === undefined ? {} : { readProblem }) });
        continue;
      }
      this.#inFlight.delete(member.id);
      if (member.pending === 1) await this.deps.store.observed(member);
      if (member.endedAt === null || found.state === 'stopped') {
        // Decided from the RECORD, never from `pending` (a tick clears that) and never from Usage having no transcript.
        const never =
          member.finalUsdMicros === undefined &&
          (member.startUsdMicros ?? 0) === 0 &&
          (await (launchProofs.get(found.id) ?? this.neverLaunched(found)));
        if (never && found.state !== 'stopped') {
          // Waiting in the start line: it holds one reserve and spends nothing yet. It is counted when it launches.
          out.push({ ...member, live: member.detached === 0, endedAt: null, unlaunched: true });
          continue;
        }
        if (never) {
          // Cancelled or failed before any launch: it spent nothing, so its membership closes with a whole $0, never with no figure.
          const endedAt = member.endedAt ?? Date.parse(found.stateAt);
          if (member.endedAt === null) await this.deps.store.ended(member, endedAt);
          await this.deps.store.final({ ...member, endedAt }, 0);
          out.push({ ...member, live: false, endedAt, finalUsdMicros: 0, finalPartial: false });
          continue;
        }
      }
      if (found.state === 'stopped') {
        const endedAt = member.endedAt ?? Date.parse(found.stateAt);
        if (member.endedAt === null) await this.deps.store.ended(member, endedAt);
        out.push({ ...member, live: false, endedAt });
      } else {
        // A resume invalidates the old final read before new money can be spent.
        if (member.endedAt !== null)
          await this.deps.store.admit({ ...member, live: true, endedAt: null }, member.intent ?? undefined);
        const { finalUsdMicros: _final, ...running } = member;
        out.push({ ...running, live: member.detached === 0, endedAt: null });
      }
    }
    return out.map(member => {
      const name = names.get(member.id);
      return name === undefined ? member : { ...member, name };
    });
  }

  /**
   * Ferrets' positive proof that no launch ever opened a pane for this record (`FerretsApi.neverLaunched`): never from `pending`, from a
   * missing handle, from `start_failed` or from Usage having no transcript. Any doubt, any read error, a port that cannot say = false.
   */
  private async neverLaunched(record: FerretSummary): Promise<boolean> {
    if (record.state !== 'starting' && record.state !== 'stopped') return false;
    try {
      return (await this.deps.ferrets.neverLaunched?.(record.id)) === true;
    } catch {
      return false;
    }
  }

  /** One Usage snapshot for every run in a tick, never a running sum. */
  private async readMoney(
    runs: readonly MoneyRun[],
    excluding?: { readonly id: string; readonly run: MoneyRun },
  ): Promise<MoneyReading> {
    const now = this.deps.nowMs();
    const zone = await this.zone();
    const day = zone === undefined ? undefined : budgetSpan('daily', now, zone);
    const selected = [...runs, ...(await this.deps.store.heldRuns())];
    const members = (await this.members(day?.startMs ?? null, selected)).filter(
      member => excluding === undefined || member.id !== excluding.id || !same(member, excluding.run),
    );
    return {
      day,
      ...(zone === undefined ? {} : { zone }),
      sessions: await this.#source.read(members),
      runs: day === undefined ? [] : await this.deps.store.runs(day.startMs),
    };
  }

  private async checkLocked(
    run: RoundRunRow,
    start: boolean,
    /** Who reads the answer: it says "by itself" only where something keeps the start. */
    next: MoneyNext,
    givenFacts?: TaskFacts | 'none',
    excluding?: string,
    persistStop = true,
    provided?: MoneyReading,
    settleTight = false,
    seat?: string,
  ): Promise<MoneyDecision> {
    // A run whose decided stop waits for the database is not decided again: one key, one item, one pending, however long it takes.
    const waiting = this.#blind.pendingFor(run);
    if (waiting !== undefined) return refused(waiting.stop.sentence, { kind: 'unknown' });
    const saved = await this.deps.store.run(run.task, run.generation);
    if (saved?.stopKey !== null && saved?.stopKey !== undefined) {
      const stop = (await this.deps.store.stops()).find(each => each.key === saved.stopKey);
      return refused(moneyHoldSentence(stop));
    }
    const facts = givenFacts === 'none' ? undefined : (givenFacts ?? (await this.factsOf(run.task)));
    if (start && facts === undefined)
      return refused('This task could not be read, so no new ferret may start.', { kind: 'unknown', passes: true });
    const changed = saved?.specDigest != null && saved.specDigest !== facts?.specDigest;
    if (start && changed)
      return refused('The approved spec changed. Approve the new version before starting more work.');
    let limits = this.deps.limits(facts ?? { project: run.project, specMarkdown: undefined });
    const settingsFile = this.deps.settingsProblem?.(run.project);
    if ((changed || facts === undefined || settingsFile !== undefined) && saved?.allowedLimits != null) {
      // A changed spec or an unreadable Board is judged by the amounts this run was allowed under, ALONE: today's settings read
      // without the approved spec would turn an approved $25 into the usual $3. A good read of the same spec refreshes them below.
      const allowed = JSON.parse(saved.allowedLimits) as MoneyRunLimits;
      limits = { ...limits, runUsd: allowed.runUsd, loopUsdPerDay: allowed.loopUsdPerDay };
    } else if (
      saved !== undefined &&
      !changed &&
      facts !== undefined &&
      run.state === 'active' &&
      settingsFile === undefined
    ) {
      // A refresh that cannot be written never ends the check: the amounts already saved judge this look (money-blind.ts).
      try {
        if (saved.allowedLimits === null)
          await this.deps.store.rememberRun(run, facts.specDigest, facts.specVersion, limits);
        // Every good read of the SAME approved spec refreshes the two stored amounts, so a confirmed raise and a cut both survive a Board fault.
        else if (facts.specApproved && saved.allowedLimits !== JSON.stringify(runMoneyLimits(limits)))
          await this.deps.store.setAllowedLimits(run, limits);
      } catch (error) {
        this.#blind.warnOnce('refresh', 'the saved limits of a run could not be refreshed; the saved ones judge', {
          task: run.task,
          error: String(error),
        });
      }
    }
    const now = this.deps.nowMs();
    const reading =
      provided ?? (await this.readMoney([run], excluding === undefined ? undefined : { id: excluding, run }));
    const { zone, day, sessions } = reading;
    const key = `${run.task}:${String(run.generation)}`;
    const beats = this.beat();
    const last = this.#lastUnknownObservation.get(key);
    // Unknown spend adds up the SAME beats as blindness (30 seconds at most each), not the time between two looks: a look that takes a
    // minute because nothing answers must not make five minutes into ten.
    const elapsed = (saved?.unknownMs ?? 0) + (last === undefined ? 0 : Math.max(0, beats - last));
    const unknown =
      zone === undefined || facts === undefined
        ? [
            ...sessions,
            {
              id: USAGE_UNAVAILABLE,
              task: run.task,
              generation: run.generation,
              project: run.project,
              startedAt: now,
              endedAt: null,
              live: false,
              unknown:
                facts === undefined
                  ? 'The task’s approved limits could not be read.'
                  : 'Usage’s day and spend could not be read.',
            },
          ]
        : sessions;
    const withSettings =
      settingsFile === undefined
        ? unknown
        : [
            ...unknown,
            {
              id: SETTINGS_UNAVAILABLE,
              task: run.task,
              generation: run.generation,
              project: run.project,
              startedAt: now,
              endedAt: null,
              live: false,
              unknown: settingsFile,
              because: 'settings' as const,
            },
          ];
    const staleNow = sessions.some(session => session.stale === true && session.task === run.task);
    const staleSeen = this.#staleLooks.get(key);
    if (!staleNow) this.#staleLooks.delete(key);
    else if (staleSeen === undefined) this.#staleLooks.set(key, { count: 1, at: now });
    else if (now < staleSeen.at || now - staleSeen.at >= MONEY_LOOK_GAP_MS)
      this.#staleLooks.set(key, { count: staleSeen.count + 1, at: now });
    const ask = (liveWaitedOut: boolean) =>
      decideMoney({
        staleLooks: this.#staleLooks.get(key)?.count ?? 0,
        run,
        runs: reading.runs,
        sessions: withSettings,
        limits,
        now,
        day,
        start,
        unknownForMs: elapsed,
        settleTight,
        liveWaitedOut,
        next,
      });
    let decision = ask(false);
    // Just under a limit while a member still lives: wait for it, but at most one role time from the first such refusal (a reviewer that
    // gave its verdict has no time limit, a helper none at all, and what is used never falls). Then it is the same stop. In memory only:
    // a restart starts the wait again, never cuts it short.
    if (decision.kind === 'refuse' && decision.tightWaits === true) {
      const held = this.#tightSince.get(key);
      // A start that lies in the future (the clock was set back) is old: the wait begins again from now. The jump alone never ends it.
      const since = held !== undefined && held.seat === seat && now >= held.since ? held.since : now;
      this.#tightSince.set(key, { seat, since });
      if (now - since >= MONEY_LIVE_WAIT_MS) decision = ask(true);
    } else if (settleTight && (decision.kind === 'allow' || decision.unknown !== true)) this.#tightSince.delete(key);
    const missing = decision.kind !== 'allow' && decision.observeUnknown === true;
    if (missing) this.#lastUnknownObservation.set(key, beats);
    else this.#lastUnknownObservation.delete(key);
    if (saved !== undefined && (missing ? elapsed : 0) !== saved.unknownMs)
      // A figure that cannot be written never stops the decision that follows (a run that was unknown a look ago and is at $3.10 now).
      try {
        await this.deps.store.unknown(run, missing ? elapsed : 0);
      } catch (error) {
        this.#blind.warnOnce('unknown-time', 'how long a run was unknown could not be saved; the check goes on', {
          task: run.task,
          error: String(error),
        });
      }
    if (decision.kind === 'stop' && persistStop) {
      const scope = decision.bound?.scope ?? 'unknown';
      const subject =
        scope === 'machine-day'
          ? 'machine'
          : scope === 'project-day'
            ? run.project
            : scope === 'task-day'
              ? run.task
              : key;
      // A cleared stop remains history. Its replacement needs a fresh request/item identity even on the same day.
      // The transaction below stamps every affected run before a lifecycle stop, so retries adopt that exact identity.
      const stopKey = `${scope}:${subject}:${scope.endsWith('-day') ? String(day?.startMs) : String(run.generation)}:${crypto.randomUUID()}`;
      const candidates = (await this.deps.runs.active())
        .filter(each => decision.onlyThisRun !== true || same(each, run))
        .filter(
          each =>
            scope === 'machine-day' ||
            (scope === 'project-day'
              ? each.project === run.project
              : scope === 'task-day'
                ? each.task === run.task
                : same(each, run)),
        );
      const affected: RoundRunRow[] = [];
      for (const each of candidates) {
        let saved: Awaited<ReturnType<MoneyStore['run']>>;
        try {
          saved = await this.deps.store.run(each.task, each.generation);
        } catch {
          // Unreadable: it is still a run that must stop. The write below says whether it can be recorded.
          affected.push(each);
          continue;
        }
        if (saved === undefined) {
          // Never saved (the save failed): it is decided on, so it is stopped; the record is written when the database is back.
          affected.push(each);
          continue;
        }
        if (saved.stopKey === null) affected.push(each);
      }
      // Refused starts/questions create no stop history or Inbox item without an active run to stop.
      if (affected.length === 0) return decision;
      const stopRecord: MoneyStop = {
        key: stopKey,
        scope,
        subject,
        dayStart: day?.startMs ?? 0,
        sentence: decision.sentence,
        at: now,
        runs: affected.map(each => ({
          task: each.task,
          generation: each.generation,
          folder: each.config.folder,
          ...(each.task === run.task && facts?.title !== undefined ? { title: facts.title } : {}),
        })),
        resetsAtMs: day?.endMs ?? now,
        timeZone: zone ?? this.deps.hostTimeZone(),
        ...(decision.because === undefined ? {} : { because: decision.because }),
        ...(decision.ferrets === undefined ? {} : { ferrets: decision.ferrets }),
        ...(decision.bound === undefined
          ? {}
          : {
              setBy: decision.bound.limit.setBy,
              usedUsd: decision.bound.usedUsd,
              limitUsd: decision.bound.limit.value,
            }),
      };
      try {
        for (const each of affected)
          if ((await this.deps.store.run(each.task, each.generation)) === undefined)
            await this.deps.store.rememberRun(each);
        await this.deps.store.stop(stopRecord, affected);
      } catch (error) {
        // DECIDED but not written: it is REMEMBERED here, and carried out after the look's runs (members, run and the item raised from
        // memory under the key the record will have), in every look, until the database takes it (settleBlind). Nothing waits in the lane.
        this.#blind.remember({ stop: stopRecord, affected }, error);
      }
    }
    return decision;
  }

  /** Called by Ferrets while it may hold its lifecycle queue. This method NEVER awaits a stop or membership stamp. */
  async admit(input: LoopStartInput): Promise<LoopStartAnswer> {
    this.#inFlight.add(input.ferret);
    let admitted = false;
    try {
      return await this.one(async () => {
        // Blind (money-blind.ts): nothing can be decided, so nothing starts. The auto-resume pass asks again every 15 seconds.
        if (this.#blind.isBlind)
          return { allow: false, sentence: BLIND_STOP_SENTENCE, refusal: { kind: 'unknown', passes: true } };
        await this.seed();
        if (input.signal.aborted) return { allow: false, sentence: 'The money check timed out; nothing was started.' };
        if (input.run.home !== undefined && this.deps.home !== undefined && input.run.home !== this.deps.home) {
          const key = `${input.ferret}:${input.run.home}`;
          if (!this.#foreignTold.has(key)) {
            this.#foreignTold.add(key);
            this.deps.warn('the copied ferret belongs to a run in another home, not a run here', {
              ferret: input.ferret,
            });
          }
          return { allow: true };
        }
        const run = await this.deps.runs.get(input.run.task);
        if (run === undefined || run.generation !== input.run.generation || run.state !== 'active') {
          const held = await this.deps.store.run(input.run.task, input.run.generation);
          const finishedHere =
            (held !== undefined &&
              (held.endedAt !== null || (run !== undefined && run.generation > input.run.generation))) ||
            (run?.generation === input.run.generation && run.state !== 'active');
          // The final Usage read can lag a normal end. That lag never turns the owner's ordinary ferret into a money hold.
          const endedForMoney =
            run?.generation === input.run.generation && run.reason?.startsWith('budget-used') === true;
          if (finishedHere && held?.stopKey == null && !endedForMoney) return { allow: true, outside: true };
          if (endedForMoney && held?.stopKey === null)
            return {
              allow: false,
              refusal: { kind: 'needs-yes' },
              sentence: 'More money is allowed. Choose More rounds on the task, or take this ferret out.',
            };
          const stop = (await this.deps.store.stops()).find(each => each.key === held?.stopKey);
          return {
            allow: false,
            refusal: { kind: stop === undefined ? 'unknown' : 'needs-yes' },
            sentence: moneyHoldSentence(
              stop,
              run?.reason?.replace(/^budget-used:?\s*/u, '') ?? 'This run is not active here.',
            ),
          };
        }
        const prior = await this.deps.store.member(input.ferret, input.run);
        // An already-live ferret has its reserve. A resume from stopped needs a new slot.
        const existing = await this.deps.ferrets.get(input.ferret as FerretId);
        const pending =
          existing === undefined ||
          (existing.state === 'starting' && (await this.deps.ferrets.handle?.(existing.id)) === undefined);
        const decision = await this.checkLocked(
          run,
          pending || existing?.state === 'stopped' || prior === undefined,
          // Only a seat the runner saved is asked for again by itself; a start or resume by hand that is refused here is over. (A member that
          // waits in the start line is kept too, but the line says its own words and never these.)
          input.intent === undefined ? 'ferret' : 'lead',
          undefined,
          pending ? input.ferret : undefined,
        );
        if (decision.kind !== 'allow') {
          // Asked ONCE before the ferret leaves the start line, so a refusal here never ends a membership: a helper that stays in the line
          // keeps its reserve and its row (the second question this block belonged to is gone).
          return { allow: false, sentence: `${decision.sentence}${decision.byHand ?? ''}`, refusal: decision.refusal };
        }
        if (input.signal.aborted) return { allow: false, sentence: 'The money check timed out; nothing was started.' };
        let baseline = prior?.startUsdMicros ?? 0;
        if (prior === undefined && existing !== undefined && !pending) {
          const read = (await this.deps.usage()?.sessionSpend([input.ferret]))?.get(input.ferret);
          if (
            read?.status !== 'read' ||
            read.cost.unpricedCalls > 0 ||
            read.readAtMs === undefined ||
            read.readAtMs < Date.parse(existing.stateAt)
          )
            return {
              allow: false,
              sentence: 'The spend at the start of this membership is not known yet.',
              refusal: { kind: 'unknown', passes: true },
            };
          baseline = read.cost.usdMicros;
        }
        if (input.signal.aborted)
          return {
            allow: false,
            sentence: 'The money check timed out; nothing was started.',
            refusal: { kind: 'unknown', passes: true },
          };
        await this.deps.store.admit(
          {
            id: input.ferret,
            task: run.task,
            generation: run.generation,
            project: run.project,
            startedAt: prior?.startedAt ?? this.deps.nowMs(),
            startUsdMicros: baseline,
            endedAt: null,
            live: true,
          },
          input.intent,
        );
        if (input.signal.aborted) {
          await this.deps.store.undoAdmission(input.ferret, run, prior);
          return {
            allow: false,
            sentence: 'The money check timed out; nothing was started.',
            refusal: { kind: 'unknown', passes: true },
          };
        }
        admitted = true;
        return { allow: true };
      });
    } finally {
      if (!admitted) this.#inFlight.delete(input.ferret);
    }
  }

  async release(ferret: string, run: Pick<MoneyRun, 'task' | 'generation'>): Promise<void> {
    await this.one(async () => {
      if ((await this.deps.ferrets.get(ferret as FerretId)) !== undefined) return;
      await this.deps.store.release(ferret, run);
      this.#inFlight.delete(ferret);
    });
  }

  async membership(ferret: string, signal: AbortSignal): Promise<'known' | 'none'> {
    return await this.one(async () => {
      await this.seed();
      if (signal.aborted) throw new Error('the membership check timed out');
      return (await this.deps.store.member(ferret)) === undefined ? 'none' : 'known';
    });
  }

  /**
   * The run's ferrets that were closed because their record cannot be read (no end was ever seen): nothing here can end them. Read from the
   * stored rows, never from memory, so a restart of Ferretry does not turn the answer back into "Stopping".
   */
  private async cannotEnd(run: MoneyRun): Promise<readonly MoneyMemberRow[]> {
    const out: MoneyMemberRow[] = [];
    for (const member of await this.deps.store.members(null, [run]))
      if (
        same(member, run) &&
        member.closed === true &&
        !member.detached &&
        member.finalPartial === true &&
        (await this.recordUnreadable(member))
      )
        out.push(member);
    return out;
  }

  private async stopped(run: RoundRunRow): Promise<boolean> {
    if (run.state === 'active') return false;
    for (const member of await this.deps.store.members(null, [run])) {
      if (!same(member, run) || member.detached) continue;
      const found = await this.deps.ferrets.get(member.id as FerretId);
      if (found?.state === 'stopped') continue;
      // Closed with a whole figure: its end was seen, so a record that is damaged since holds nothing. (One that works again has a record.)
      if (found === undefined && member.closed === true && member.finalPartial !== true) continue;
      if (found === undefined && (await this.goneFor(member.id))) continue;
      return false;
    }
    return true;
  }

  async snapshot(task: string): Promise<MoneySnapshot> {
    const run = await this.deps.runs.get(task);
    if (run === undefined) throw new ApiError(404, 'This task has no run.', 'not-found');
    const facts = await bounded(
      this.deps.after,
      READ_BOUND_MS,
      'the task’s facts',
      async () => await this.deps.facts(task),
    );
    if (facts === undefined) throw new ApiError(409, 'The current spec could not be read.', 'version-conflict');
    const version = facts.specVersion ?? Number(/^([1-9][0-9]*):/u.exec(facts.specDigest ?? '')?.[1]);
    if (!Number.isSafeInteger(version) || version < 1)
      throw new ApiError(503, 'The current spec version could not be read.', 'unavailable');
    const amount = (limits: EffectiveLimits): number =>
      Math.min(
        limits.runUsd.value,
        limits.loopUsdPerDay.value,
        limits.projectUsdPerDay.value,
        limits.machineUsdPerDay.value,
      );
    const amountUsd = amount(this.deps.limits(facts));
    const settingUsd = amount(this.deps.limits({ ...facts, ownerMoneyApproved: false }));
    const saved = await this.deps.store.run(task, run.generation);
    const stop = (await this.deps.store.stops()).find(each => each.key === saved?.stopKey);
    // The limits are unknown while their settings cannot be read: no amount is promised, and Go on is not offered.
    const settingsFile = this.deps.settingsProblem?.(run.project);
    let allowAvailable = false;
    let sentence = stop?.sentence ?? `May use up to $${amountUsd.toFixed(2)}. Today’s spend still counts.`;
    let refusal: MoneySnapshot['refusal'];
    let leftUsd: number | undefined;
    // A ferret whose record cannot be read is never ended from here: that is said, instead of "Stopping" for ever.
    const stuck = stop === undefined ? [] : await this.cannotEnd(run);
    const stopping = stop !== undefined && stuck.length === 0 && !(await this.stopped(run));
    if (stuck.length > 0) {
      sentence = cannotEndWords(stuck);
      refusal = { kind: 'unknown', because: 'cannot-end' };
    } else if (stopping) sentence = 'Stopping. This takes a few seconds.';
    else if (settingsFile !== undefined) {
      sentence = moneySettingsCardSentence(settingsFile);
      refusal = { kind: 'unknown', because: 'settings' };
    } else if (!facts.specApproved) sentence = 'Approve the current spec before allowing more money.';
    else if (stop !== undefined || (run.state !== 'active' && run.reason?.startsWith('budget-used'))) {
      const reading = await this.readMoney(await this.deps.runs.active());
      const preview = decideMoney({
        run: { ...run, generation: run.generation + 1, startedAt: this.deps.nowMs() },
        runs: reading.runs,
        sessions: reading.sessions,
        limits: this.deps.limits(facts),
        now: this.deps.nowMs(),
        day: reading.day,
        start: true,
        unknownForMs: 0,
        next: 'card',
      });
      allowAvailable = preview.kind === 'allow';
      if (preview.kind === 'allow') leftUsd = preview.leftUsd;
      if (preview.kind !== 'allow') {
        refusal = {
          ...preview.refusal,
          ...(preview.because === undefined ? {} : { because: preview.because }),
          ...(preview.bound === undefined
            ? {}
            : {
                setBy: preview.bound.limit.setBy,
                usedUsd: preview.bound.usedUsd,
                limitUsd: preview.bound.limit.value,
                ...(preview.bound.closedHeld > 0 ? { closed: preview.bound.closedHeld } : {}),
              }),
        };
        sentence = `${preview.sentence}${preview.bound?.limit.setBy === 'spec' ? ` ${SPEC_MONEY_RECOVERY}` : ''}`;
      } else if (stop?.setBy === 'spec')
        sentence = `May use up to $${leftUsd?.toFixed(2)} more. Press Go on here. What this task used today counts toward the new amount.`;
      // The ferret is taken out, its record can be read again or the settings file is repaired: that is over, so what helps now is said.
      else if (
        stop?.because === 'settings' ||
        stop?.because === 'record-unread' ||
        stop?.because === 'inner-agents' ||
        stop?.because === 'agents-unread'
      )
        sentence = `May use up to $${leftUsd?.toFixed(2)} more. Press Go on here.`;
    }
    return {
      task,
      generation: run.generation,
      version,
      amountUsd,
      settingUsd,
      sentence,
      allowAvailable,
      ...(stopping ? { stopping: true as const } : {}),
      ...(leftUsd === undefined ? {} : { leftUsd }),
      ...(refusal === undefined ? {} : { refusal }),
    };
  }

  private async matching(task: string, consent: MoneyConsent): Promise<RoundRunRow> {
    const current = await this.snapshot(task);
    if (
      current.version !== consent.version ||
      current.generation !== consent.generation ||
      current.amountUsd !== consent.amountUsd
    )
      throw new ApiError(409, 'The run, version or amount changed. Read it again.', 'version-conflict');
    const run = await this.deps.runs.get(task);
    if (run === undefined || run.generation !== consent.generation)
      throw new ApiError(409, 'The run changed. Read it again.', 'version-conflict');
    return run;
  }

  /** The route has claimed the person's proof. This releases a hold, never restarts work or resets a day's spend. */
  async allow(task: string, consent: MoneyConsent): Promise<void> {
    await this.one(async () => {
      await this.seed();
      const run = await this.matching(task, consent);
      if (!(await this.stopped(run))) throw new ApiError(409, 'Stopping. This takes a few seconds.', 'conflict');
      const saved = await this.deps.store.run(task, run.generation);
      if (saved?.stopKey === null || saved?.stopKey === undefined)
        throw new ApiError(409, 'This run has no money hold to allow.', 'conflict');
      const facts = await bounded(
        this.deps.after,
        READ_BOUND_MS,
        'the task’s facts',
        async () => await this.deps.facts(task),
      );
      if (facts === undefined) throw new ApiError(503, 'The task could not be read.', 'unavailable');
      if (!facts.specApproved)
        throw new ApiError(409, 'Approve the current spec before allowing more money.', 'version-conflict');
      await this.deps.store.finish(run);
      const probe = { ...run, generation: run.generation + 1, startedAt: this.deps.nowMs() };
      const decision = await this.checkLocked(probe, true, 'card', facts, undefined, false);
      if (decision.kind !== 'allow')
        throw new ApiError(409, decision.sentence, 'money_refused', undefined, { money: decision.refusal });
      await this.matching(task, consent);
      await this.deps.store.clearStop(run, this.deps.nowMs());
    });
  }

  /** The call name of a ferret, for the sentences a passkey is asked with; nothing when it is not known. */
  async label(ferret: string): Promise<string | undefined> {
    return (await this.deps.ferrets.get(ferret as FerretId))?.name;
  }

  /** Freeze the last snapshot immediately. Clearing the core stamp happens after releasing the money queue. */
  async detach(task: string, consent: MoneyConsent, ferret: string): Promise<void> {
    await this.one(async () => {
      await this.seed();
      const run = await this.matching(task, consent);
      const member = await this.deps.store.member(ferret, run);
      if (member === undefined) throw new ApiError(404, 'This ferret is not in that run.', 'not-found');
      if (!member.closed) await this.deps.store.ended(member, this.deps.nowMs());
      await this.deps.store.closeMembership(
        member,
        member.finalUsdMicros ?? this.#source.latestRaw(ferret),
        member.finalUsdMicros === undefined || member.finalPartial === true,
        true,
      );
    });
    const found = await this.deps.ferrets.get(ferret as FerretId);
    if (
      found?.loopRunUnreadable ||
      (found?.loopRun?.task === task && found.loopRun.generation === consent.generation)
    ) {
      const id = found.id;
      await bounded(
        this.deps.after,
        READ_BOUND_MS,
        'the run stamp',
        async () => await this.deps.ferrets.setLoopRun?.(id, undefined),
      );
    }
  }

  /** Queue order: snapshot/decide in the money queue, release it, THEN enter any Ferrets lifecycle queue. */
  async tick(): Promise<void> {
    // The job's own beat: it counts whether or not a look is running, so a look that hangs cannot stop the count.
    const blind = this.#blind.beat();
    this.beat();
    const now = this.deps.nowMs();
    let mine = this.#current;
    if (mine !== undefined && !mine.abandoned && (now < mine.startedAt || now - mine.startedAt >= LOOK_GIVE_UP_MS)) {
      // A look that is not finished after the fixed time counts as NOT finished: it is given up (a late answer of it writes no
      // figure and starts nothing) and the next one begins. One await without a limit can never take the limits from every run.
      mine.abandoned = true;
      this.deps.warn('a money look did not finish in time; it was given up and a new one began', {});
    }
    if (mine === undefined || mine.abandoned) {
      const token: { readonly startedAt: number; abandoned: boolean; promise: Promise<void> } = {
        startedAt: now,
        abandoned: false,
        promise: Promise.resolve(),
      };
      token.promise = this.look(token).finally(() => {
        if (this.#current === token) this.#current = undefined;
      });
      this.#current = token;
      mine = token;
    }
    if (blind)
      await bounded(this.deps.after, LANE_HOLD_MS, 'the blind stop', () =>
        this.#blind.actBlind(
          this.#known,
          this.#lastFailure ?? new Error('Loops could not finish a look for five minutes'),
          this.#goodLookAt,
        ),
      ).catch(() => undefined);
    const look = mine;
    // The job must beat every 15 s even when this look hangs (a kernel job never runs twice at once): this call answers after less than
    // 15 s and the look goes on by itself. The give-up after 60 s is decided at the next beat, above.
    for (;;) {
      let cancel = () => {};
      const late = new Promise<'late'>(resolve => {
        cancel = this.deps.after(TICK_WAIT_MS, () => resolve('late'));
      });
      const outcome = await Promise.race([look.promise.then(() => 'done' as const), late]).finally(() => cancel());
      if (outcome === 'done') return;
      // Also when the clock was set back: the wait is by the clock, so a time before the start counts as the wait being over.
      if (this.deps.nowMs() < now || this.deps.nowMs() - now >= TICK_WAIT_MS) return;
    }
  }

  /** The stop keys that exist only in memory: the item for one stays open (items.reconcile leaves them alone). */
  memoryKeys(): ReadonlySet<string> {
    return this.#blind.memoryKeys();
  }

  /** The beat the money count runs on: the time since the last one, at most 30 seconds (a sleeping computer is not time watched). */
  private beat(): number {
    const now = this.deps.nowMs();
    const gap = this.#lastBeatAt === undefined ? 0 : Math.min(MAX_LOOK_MS, Math.max(0, now - this.#lastBeatAt));
    this.#lastBeatAt = now;
    this.#beatTotal += gap;
    return this.#beatTotal;
  }

  /**
   * One look, and the fact whether it FINISHED. A look that did not finish twice in a row over five observed minutes makes the watcher
   * blind: every stamped member stops through Ferrets alone and one item is raised from memory (money-blind.ts).
   */
  private async look(token: { abandoned: boolean }): Promise<void> {
    let finished: boolean;
    try {
      finished = await this.tickOnce(token);
    } catch (error) {
      // A look that cannot even read the active runs: what the database said is what the item will say.
      if (error instanceof LoopsStoreError) this.#lastFailure = error;
      throw error;
    }
    // A look that was given up counts for nothing, whatever it finds out late.
    if (finished && !token.abandoned) {
      // A good look is remembered, at most once a minute; a write that fails means THIS look was not good.
      const now = this.deps.nowMs();
      if (this.#goodLookWrittenAt === undefined || now < this.#goodLookWrittenAt || now - this.#goodLookWrittenAt >= 60_000)
        try {
          await this.deps.store.rememberGoodLook(now);
          this.#goodLookWrittenAt = now;
          // The moment that names an episode is the one that was STORED: after a restart the same moment is read back, so the key is the same.
          this.#goodLookAt = now;
        } catch (error) {
          finished = false;
          if (error instanceof LoopsStoreError) this.#lastFailure = error;
        }
      if (finished) {
        this.#blind.finished();
      }
    }
  }

  /** The host already bounds beforeListen to five seconds. Its wait never becomes the tick's in-flight promise. */
  async boot(): Promise<void> {
    await this.tick();
    await Promise.allSettled(this.#repairBatch);
  }

  /** True when the look finished: nothing it needs from the database failed. A failing step is said and the look goes on. */
  private async tickOnce(token: { readonly abandoned: boolean }): Promise<boolean> {
    let finished = true;
    const failed = (what: string, error: unknown, detail: Readonly<Record<string, string>> = {}): void => {
      // Only the loops DATABASE failing makes the watcher blind: another plugin's failure is said, never a stop of every loop.
      if (error instanceof LoopsStoreError) {
        finished = false;
        this.#lastFailure = error;
      }
      this.#blind.warnOnce(what, what, { ...detail, error: String(error) });
    };
    const active = await this.deps.runs.active();
    // Before the early return: with no run going the item must still close once the file reads well again.
    await this.boundedSettlement('settings-item', {}, async () => {
      try {
        const files = this.deps.settingsProblems?.([...new Set(active.map(run => run.project))]) ?? [];
        await this.deps.settingsItem?.(files);
      } catch (error) {
        this.deps.warn('the settings item could not be updated', { error: String(error) });
      }
    });
    // Only what the last good read shows: a run that ended long ago must not stand in an item, nor be its "first" run.
    this.#known.clear();
    for (const run of active)
      this.#known.set(`${run.task}:${String(run.generation)}`, {
        task: run.task,
        generation: run.generation,
        project: run.project,
        folder: run.config.folder,
      });
    if (active.length > 0)
      await this.one(async () => await this.seed()).catch((error: unknown) =>
        failed('the money seed could not be written; the look goes on', error),
      );
    if (!this.#scanned)
      try {
        this.#storedGoodLook = await this.deps.store.lastGoodLook();
      } catch (error) {
        failed('the last good look could not be read; no earlier blind stop is looked for', error);
      }
    await this.settleBlind(active, failed);
    let held: Awaited<ReturnType<MoneyStore['heldRuns']>> = [];
    try {
      held = await this.deps.store.heldRuns();
    } catch (error) {
      failed('held money runs could not be read; the look goes on', error);
    }
    let unclosed = false;
    try {
      unclosed = await this.deps.store.hasUnclosedMembers();
    } catch (error) {
      failed('open members could not be read; the look goes on', error);
      unclosed = true;
    }
    if (active.length === 0 && held.length === 0 && !unclosed) return finished;
    try {
      this.#repairBatch = await this.upgrade(active);
    } catch (error) {
      this.deps.warn('membership could not be refreshed; existing stops are still enforced', { error: String(error) });
    }
    let reading: MoneyReading | undefined;
    try {
      reading = await this.one(async () => await this.readMoney(active));
    } catch (error) {
      failed('what the runs spent could not be read; each run is still checked', error);
    }
    const allFacts = await this.factsOfAll(active.map(run => run.task));
    const broken = new Map<RoundRunRow, unknown>();
    for (const run of active) {
      // A look that was given up writes nothing more: the next look has begun and is the one that counts.
      if (token.abandoned) return false;
      const facts = allFacts.get(run.task);
      // A failed save never skips the check, and one run's failure never ends the look for the others. One run that fails is NOT the
      // watcher blind: only every run failing is (below). A run that fails for five minutes while others are fine gets its own stop.
      let broke: unknown;
      try {
        await this.deps.store.rememberRun(run, facts?.specDigest, facts?.specVersion);
      } catch (error) {
        broke = error;
        this.#blind.warnOnce(
          'what the task spent could not be saved; its limits are still checked',
          'what the task spent could not be saved; its limits are still checked',
          { task: run.task, error: String(error) },
        );
      }
      try {
        // 'none': asked and not answered. checkLocked does not ask the silent Board a second time in the same look.
        await this.one(
          async () => await this.checkLocked(run, false, 'lead', facts ?? 'none', undefined, true, reading),
        );
      } catch (error) {
        broke = error;
        this.#blind.warnOnce(
          'the task’s money could not be checked; no new member may start',
          'the task’s money could not be checked; no new member may start',
          { task: run.task, error: String(error) },
        );
      }
      const runKey = `${run.task}:${String(run.generation)}`;
      if (broke === undefined) {
        this.#runFailing.delete(runKey);
        this.#runFailStopped.delete(runKey);
      } else broken.set(run, broke);
    }
    if (
      active.length > 0 &&
      broken.size === active.length &&
      [...broken.values()].every(each => each instanceof LoopsStoreError)
    ) {
      // EVERY active run failed (also when there is only one): nothing can be judged, which is the blind watch's case. The run's own
      // stop below is not made then, so the item and the stop never both speak.
      finished = false;
      this.#lastFailure = [...broken.values()].at(-1);
    } else for (const [run, error] of broken) await this.stopFailingRun(run, error);
    // The decided stops that could not be written are carried out here, outside the lane, in every look until the database takes them.
    await this.#blind.carryOutAll().catch(() => undefined);
    // A look that was given up settles and tells nothing: the next one has begun.
    if (token.abandoned) return false;
    let stops: Awaited<ReturnType<MoneyStore['stops']>> = [];
    try {
      stops = await this.deps.store.stops();
    } catch (error) {
      failed('the saved money stops could not be read; the look goes on', error);
    }
    // Never call stop while holding #tail: a helper's start may already be awaiting our admission on that same queue.
    let members: Awaited<ReturnType<MoneyStore['members']>> = [];
    try {
      members = await this.deps.store.members(reading?.day?.startMs ?? null, [...active, ...held]);
    } catch (error) {
      failed('the members of the runs could not be read; the look goes on', error);
    }
    await Promise.all([
      ...active.map(
        async run =>
          await this.boundedSettlement(`run:${run.task}:${run.generation}`, { task: run.task }, async () => {
            const money = await this.deps.store.run(run.task, run.generation);
            const stop = stops.find(each => each.key === money?.stopKey);
            if (stop !== undefined) await this.deps.stopRun(run, stop.sentence);
          }),
      ),
      ...members.map(
        async member =>
          await this.boundedSettlement(
            `member:${member.id}:${member.task}:${member.generation}`,
            { ferret: member.id },
            async () => {
              const key = `${member.id}:${member.task}:${String(member.generation)}`;
              try {
                await this.settleMember(member, stops);
              } catch (error) {
                // Only a RECORD that cannot be read is waited out and closed: a failed stop or stamp (the runner is away) is tried again at
                // the next look, because the ferret may still run and its growing figure must go on counting.
                if (!this.#recordUnread.has(member.id)) throw error;
                await this.unreadableMember(member, key, error);
                return;
              }
              // A really damaged record does not throw: Ferrets leaves it out of the roster (get answers nothing, and the roster is not whole).
              if (!member.closed && this.#recordUnread.has(member.id)) await this.unreadableMember(member, key);
              else this.#unreadableMembers.delete(key);
            },
          ),
      ),
    ]);
    // The items and the message to a ferret answer to nobody here: they are bounded like a stop, so they never hold the look of other runs.
    await this.boundedSettlement('items', {}, async () => {
      try {
        await this.deps.tell(stops);
      } catch (error) {
        this.deps.warn('the money item could not be updated; saved stops are still enforced', { error: String(error) });
      }
    });
    return finished;
  }

  /**
   * The database is readable again: write what was decided while it was not. A stop that was decided but could not be written is
   * written now; a run whose members were stopped by a blind watch gets the ordinary `unknown` stop, so nothing goes on by itself and
   * nothing is stuck. After a restart the memory is gone: the fact is taken from Ferrets (a stamped member that a plugin stopped, whose
   * row here is still open), never from memory alone.
   */
  private async settleBlind(
    active: readonly RoundRunRow[],
    failed: (what: string, error: unknown, detail?: Readonly<Record<string, string>>) => void,
  ): Promise<void> {
    for (const pending of this.#blind.pending)
      try {
        for (const run of pending.affected)
          if ((await this.deps.store.run(run.task, run.generation)) === undefined)
            await this.deps.store.rememberRun(run);
        await this.deps.store.stop(pending.stop, pending.affected);
        this.#blind.written(pending.stop.key);
      } catch (error) {
        failed('a decided money stop could not be written yet; it stays carried out', error, { key: pending.stop.key });
      }
    try {
      const { runs, since } = await this.blindRuns(active);
      this.#scanned = true;
      if (runs.length === 0) {
        if (this.#blind.episodeKey !== undefined && this.#blind.pending.length === 0) this.#blind.closeEpisode();
        return;
      }
      const first = runs.map(run => `${run.task}:${String(run.generation)}`).sort()[0];
      const now = this.deps.nowMs();
      const record: MoneyStop = {
        key: this.#blind.episodeKey ?? blindKey(first ?? 'machine', since),
        scope: 'unknown',
        subject: 'blind',
        dayStart: 0,
        sentence: BLIND_STOP_SENTENCE,
        at: now,
        runs: runs.map(run => ({ task: run.task, generation: run.generation, folder: run.config.folder })),
        resetsAtMs: now,
        timeZone: this.deps.hostTimeZone(),
      };
      try {
        await this.deps.store.stop(record, runs);
      } catch (error) {
        // Found after a restart but not writable yet (the disk is still full): it is REMEMBERED, so every look tries again and the
        // item stays open, instead of waiting for the next restart to look again.
        this.#blind.remember({ stop: record, affected: runs }, error);
        throw error;
      }
      this.#blind.closeEpisode();
    } catch (error) {
      failed('the stop of a run that was stopped blind could not be written yet', error);
    }
  }

  /** One run whose own check or save fails for five minutes while the others are fine: its own 'unknown' stop, never the whole machine's. */
  private async stopFailingRun(run: RoundRunRow, error: unknown): Promise<void> {
    const runKey = `${run.task}:${String(run.generation)}`;
    const beats = this.beat();
    const first = this.#runFailing.get(runKey) ?? beats;
    this.#runFailing.set(runKey, first);
    if (beats - first < FAILING_RUN_MS || this.#runFailStopped.has(runKey)) return;
    this.#runFailStopped.add(runKey);
    const now = this.deps.nowMs();
    const stop: MoneyStop = {
      key: `unknown:run:${runKey}:${String(now)}`,
      scope: 'unknown',
      subject: runKey,
      dayStart: 0,
      sentence: 'Loops could not check what this run spent, so it was stopped. Nothing goes on by itself.',
      at: now,
      runs: [{ task: run.task, generation: run.generation, folder: run.config.folder }],
      resetsAtMs: now,
      timeZone: this.deps.hostTimeZone(),
    };
    try {
      if ((await this.deps.store.run(run.task, run.generation)) === undefined) await this.deps.store.rememberRun(run);
      await this.deps.store.stop(stop, [run]);
    } catch (reason) {
      this.#blind.remember({ stop, affected: [run] }, reason ?? error);
    }
  }

  /** The active runs without a stop whose stamped members were stopped while Loops could not save, and the moment the first stood stopped. */
  private async blindRuns(active: readonly RoundRunRow[]): Promise<{ runs: readonly RoundRunRow[]; since: number }> {
    const remembered = this.#blind.episodeKey !== undefined;
    // Without the memory of an episode ONLY the first look after the start asks: the runner stops a reviewer the ordinary way all day,
    // and a run is never stopped as "could not save" because a restart came soon after.
    if (!remembered && (this.#scanned || this.#storedGoodLook === undefined))
      return { runs: [], since: Number.POSITIVE_INFINITY };
    const goodLook = this.#storedGoodLook;
    const keys = new Set<string>();
    let since = Number.POSITIVE_INFINITY;
    const roster = await this.deps.ferrets.list();
    for (const each of roster) {
      const stamp = each.loopRun;
      if (stamp === undefined || each.state !== 'stopped') continue;
      if (!remembered) {
        // ALL the stamped members of that run must stand stopped, within a minute of each other: one reviewer stopped by the runner while
        // the builder lives is ordinary work, not a blind stop.
        const mates = roster.filter(
          other => other.loopRun?.task === stamp.task && other.loopRun.generation === stamp.generation,
        );
        const times = mates.map(other => Date.parse(other.stateAt));
        if (mates.some(other => other.state !== 'stopped') || Math.max(...times) - Math.min(...times) > 60_000)
          continue;
        // Blind can never come earlier than five minutes after the last good look (stored once a minute: four): a stop that came sooner is
        // the runner's ordinary work, whatever happened after it. No stored time: the run goes on (the ordinary five minutes decide).
        if (goodLook === undefined || Date.parse(each.stateAt) - goodLook < 4 * 60_000) continue;
        // After a restart: a stop by a plugin, a minute old, of a member whose row here never learned it ended.
        if (this.deps.nowMs() - Date.parse(each.stateAt) < 60_000) continue;
        const read = await this.deps.ferrets.causes?.(each.id as FerretId);
        const last = read?.kind === 'read' ? read.causes.at(-1) : undefined;
        if (last === undefined || last.act !== 'stop' || last.actor.kind !== 'plugin') continue;
        const row = await this.deps.store.member(each.id, stamp);
        if (row === undefined || row.closed || row.endedAt !== null) continue;
      }
      keys.add(`${stamp.task}:${String(stamp.generation)}`);
      since = goodLook ?? since;
    }
    const out: RoundRunRow[] = [];
    for (const run of active) {
      if (!keys.has(`${run.task}:${String(run.generation)}`)) continue;
      let saved = await this.deps.store.run(run.task, run.generation);
      if (saved === undefined) {
        await this.deps.store.rememberRun(run);
        saved = await this.deps.store.run(run.task, run.generation);
      }
      if (saved !== undefined && saved.stopKey === null) out.push(run);
    }
    return { runs: out, since };
  }

  /** The task's facts, or `undefined` when the Board fails or does not answer within the bound: money then judges by what it stored. */
  private async factsOf(task: string): Promise<TaskFacts | undefined> {
    let cancel = () => {};
    const late = new Promise<undefined>(resolve => {
      cancel = this.deps.after(READ_BOUND_MS, () => resolve(undefined));
    });
    try {
      return await Promise.race([this.deps.facts(task).catch(() => undefined), late]);
    } finally {
      cancel();
    }
  }

  /** The facts of several tasks, read side by side under ONE bound: a Board that does not answer costs one bound, not one per run. */
  private async factsOfAll(tasks: readonly string[]): Promise<ReadonlyMap<string, TaskFacts | undefined>> {
    const found = new Map<string, TaskFacts | undefined>();
    let cancel = () => {};
    const late = new Promise<void>(resolve => {
      cancel = this.deps.after(READ_BOUND_MS, resolve);
    });
    try {
      await Promise.race([
        Promise.all(
          tasks.map(async task => {
            found.set(task, await this.deps.facts(task).catch(() => undefined));
          }),
        ),
        late,
      ]);
    } finally {
      cancel();
    }
    return new Map(tasks.map(task => [task, found.get(task)]));
  }

  /** The deadline releases the tick, not the underlying work. Never pile more work on a still-running settlement. */
  private async boundedSettlement(
    key: string,
    detail: Readonly<Record<string, string>>,
    work: () => Promise<void>,
  ): Promise<void> {
    const pending = this.#settlements.get(key);
    if (pending !== undefined && this.deps.nowMs() >= pending.startedAt && this.deps.nowMs() - pending.startedAt < SETTLEMENT_STUCK_MS) {
      if (this.deps.nowMs() - pending.warnedAt >= 60_000) {
        pending.warnedAt = this.deps.nowMs();
        this.deps.warn('a money settlement is still running; another was not started', detail);
      }
      return;
    }
    // One that has hung for five minutes no longer shuts this settlement: a new one starts (at most one stuck copy per five minutes), and
    // the old one's late end never clears the new one's mark.
    if (pending !== undefined)
      this.deps.warn('a money settlement hung for five minutes; a new one was started', detail);
    const held = { work: Promise.resolve().then(work), warnedAt: this.deps.nowMs(), startedAt: this.deps.nowMs() };
    this.#settlements.set(key, held);
    const clear = () => {
      if (this.#settlements.get(key) === held) this.#settlements.delete(key);
    };
    void held.work.then(clear, clear);
    let cancel = () => {};
    const deadline = new Promise<void>((_resolve, reject) => {
      cancel = this.deps.after(15_000, () => reject(new Error('The money stop did not finish within 15 seconds.')));
    });
    try {
      await Promise.race([held.work, deadline]);
    } catch (error) {
      this.deps.warn('a money stop or settlement did not finish; later ticks check it again', {
        ...detail,
        error: String(error),
      });
      held.warnedAt = this.deps.nowMs();
    } finally {
      cancel();
    }
  }

  private async clearMemberStamp(member: MoneyMemberRow): Promise<void> {
    const found = await this.deps.ferrets.get(member.id as FerretId);
    const latest = found?.loopRunUnreadable ? await this.deps.store.member(member.id) : undefined;
    if (
      (found?.loopRun?.task === member.task && found.loopRun.generation === member.generation) ||
      (found?.loopRunUnreadable &&
        latest !== undefined &&
        same(latest, member) &&
        (latest.closed || (await this.deps.store.run(member.task, member.generation))?.endedAt != null))
    )
      await this.deps.ferrets.setLoopRun?.(found.id, undefined);
  }

  /** Cost closure and owner detach are different facts: a money-held stamp survives a frozen final reading. */
  private async settleMember(member: MoneyMemberRow, stops: readonly MoneyStop[]): Promise<void> {
    const fresh = await this.deps.store.member(member.id, member);
    if (fresh === undefined) return;
    member = fresh;
    const history = await this.deps.store.run(member.task, member.generation);
    if (history?.stopKey !== null && history?.stopKey !== undefined && member.detached === 0) {
      const found = await this.deps.ferrets.get(member.id as FerretId);
      if (found !== undefined && found.loopRun === undefined && !found.loopRunUnreadable) {
        await this.deps.ferrets.setLoopRun?.(found.id, { task: member.task, generation: member.generation });
        this.deps.warn('a missing run stamp was restored for a money-stopped member', { ferret: member.id });
      }
      if (found !== undefined && found.state !== 'stopped')
        await this.deps.ferrets.stop(
          member.id as FerretId,
          'polite',
          stops.find(stop => stop.key === history.stopKey)?.sentence ?? 'Stopped for money.',
        );
      const stopped = await this.deps.ferrets.get(member.id as FerretId);
      if (!member.closed && stopped?.state === 'stopped')
        await this.freezeMember(member, member.endedAt ?? Date.parse(stopped.stateAt));
      else if (!member.closed && stopped === undefined && member.endedAt !== null && (await this.goneFor(member.id)))
        await this.freezeMember(member, member.endedAt);
      return;
    }
    if (member.closed) return await this.clearMemberStamp(member);
    if (
      member.endedAt !== null &&
      (await this.deps.ferrets.get(member.id as FerretId)) === undefined &&
      (await this.goneFor(member.id))
    ) {
      await this.freezeMember(member, member.endedAt, true);
      return;
    }
    const run = await this.deps.runs.get(member.task);
    if (
      (run !== undefined && (run.generation !== member.generation || run.state !== 'active')) ||
      history?.endedAt != null
    ) {
      if (run?.generation === member.generation) await this.deps.store.finish(run);
      const endedAt = history?.endedAt ?? run?.endedAt ?? this.deps.nowMs();
      await this.freezeMember(member, endedAt, true);
    }
  }

  /**
   * A member whose ferret RECORD cannot be read never closes and so counts on every day: every other task's new start would be refused for
   * ever. After five observed minutes (and only once its own run has its stop, or has ended, so that the run is never let off) it closes as
   * partial with the last known figure: no known figure leaves it unknown for its OWN run (never $0), and other tasks start again.
   */
  /**
   * Whether this member's ferret record cannot be read: a read that throws, or no record while Ferrets NAMES this id among the records it
   * could not read. Another ferret's damaged record names nobody else, and a load that has not settled names nobody (no id is blamed then).
   */
  private async recordUnreadable(member: MoneyMemberRow): Promise<boolean> {
    try {
      const found = await this.deps.ferrets.get(member.id as FerretId);
      if (found !== undefined) return false;
      return (await this.deps.ferrets.unreadableRecords?.())?.has(member.id) === true;
    } catch {
      return true;
    }
  }

  /**
   * A member without a record is GONE (never ran, or cleaned away) once the load has settled, its id is not among the unreadable ones and the
   * list does not hold it. One damaged ferret ANYWHERE makes `rosterComplete` false for everybody; it never decides about another id.
   * A port that cannot name the unreadable ones keeps the old rule (the roster must be whole).
   */
  private async goneFor(id: string): Promise<boolean> {
    const unread = await this.deps.ferrets.unreadableRecords?.().catch(() => undefined);
    if (unread === undefined && (await this.deps.ferrets.rosterComplete?.()) !== true) return false;
    if (unread?.has(id) === true) return false;
    return !(await this.deps.ferrets.list()).some(each => each.id === id);
  }

  private async unreadableMember(member: MoneyMemberRow, key: string, error?: unknown): Promise<void> {
    const now = this.deps.nowMs();
    const seen = this.#unreadableMembers.get(key);
    const ms = (seen?.ms ?? 0) + (seen === undefined ? 0 : Math.min(MAX_LOOK_MS, Math.max(0, now - seen.at)));
    this.#unreadableMembers.set(key, { ms, at: now });
    const lastWarned = this.#unreadableWarned.get(key) ?? 0;
    if (now - lastWarned >= 60_000) {
      this.#unreadableWarned.set(key, now);
      this.deps.warn('a member whose ferret record cannot be read is waited for', {
        ferret: member.id,
        ...(error === undefined ? {} : { error: String(error) }),
      });
    }
    if (ms < MONEY_UNKNOWN_GRACE_MS) return;
    const history = await this.deps.store.run(member.task, member.generation);
    if (history?.stopKey == null && history?.endedAt == null) return;
    const known = member.finalUsdMicros ?? this.#source.latestRaw(member.id);
    // Its end is now: without one it would count again on every later day, and Take out could not repair that.
    if (member.endedAt === null) await this.deps.store.ended(member, now);
    await this.deps.store.closeMembership(member, known, true);
    this.#unreadableMembers.delete(key);

    this.deps.warn('a member whose ferret record cannot be read was closed with its last known figure', {
      ferret: member.id,
    });
  }

  /** Each ended member gets five observed minutes of its own; no night switched off and no earlier unknown wait. */
  private async freezeMember(member: MoneyMemberRow, endedAt: number, clearStamp = false): Promise<boolean> {
    if (member.endedAt === null) await this.deps.store.ended(member, endedAt);
    // A run that ends while a helper still waits in the start line: it never launched, so its whole figure is the $0 it started with
    // (never a closed row with no figure, which would hold the task's next rounds until the day turns).
    if (member.finalUsdMicros === undefined && (member.startUsdMicros ?? 0) === 0) {
      const record = await this.deps.ferrets.get(member.id as FerretId).catch(() => undefined);
      if (record !== undefined && (await this.neverLaunched(record)))
        await this.deps.store.final({ ...member, endedAt }, 0);
    }
    const [reading] = await this.#source.read([{ ...member, live: false, endedAt }]);
    const after = await this.deps.store.member(member.id, member);
    if (after === undefined || after.closed) return true;
    const key = `${member.id}:${member.task}:${String(member.generation)}`;
    if (after.finalUsdMicros !== undefined && !after.finalPartial) {
      if (clearStamp) await this.clearMemberStamp(member);
      await this.deps.store.closeMembership(member, after.finalUsdMicros, false);
      this.#lastClosingObservation.delete(key);
      return true;
    }
    if (reading?.usdMicros !== undefined)
      await this.deps.store.endingFloor(member, reading.usdMicros + (member.startUsdMicros ?? 0));
    const now = this.deps.nowMs();
    const last = this.#lastClosingObservation.get(key);
    const elapsed = after.closeWaitMs + (last === undefined ? 0 : Math.min(MAX_LOOK_MS, Math.max(0, now - last)));
    this.#lastClosingObservation.set(key, now);
    if (elapsed !== after.closeWaitMs) await this.deps.store.closingWait(member, elapsed);
    if (elapsed < MONEY_UNKNOWN_GRACE_MS) return false;
    if (clearStamp) await this.clearMemberStamp(member);
    await this.deps.store.closeMembership(
      member,
      reading?.usdMicros === undefined ? undefined : reading.usdMicros + (member.startUsdMicros ?? 0),
      true,
    );
    this.#lastClosingObservation.delete(key);
    return true;
  }

  /** Lifecycle stamps happen OUTSIDE the money queue, so a concurrent resume may ask admission without deadlocking. */
  private async upgrade(active: readonly RoundRunRow[]): Promise<readonly Promise<void>[]> {
    if (active.length === 0) return [];
    const batch: Promise<void>[] = [];
    const activeKeys = new Set(active.map(run => `${run.task}:${String(run.generation)}`));
    const rows = await this.deps.store.members(null, active);
    const excluded = new Set(
      rows
        .filter(member => member.closed || member.detached)
        .map(member => `${member.id}:${member.task}:${String(member.generation)}`),
    );
    const roots = rows.filter(
      member => !member.closed && activeKeys.has(`${member.task}:${String(member.generation)}`),
    );
    const roster = await this.deps.ferrets.list();
    const memberships = new Map(roots.map(member => [member.id, { task: member.task, generation: member.generation }]));
    for (let pass = 0; pass <= roster.length; pass += 1) {
      let grew = false;
      for (const ferret of roster) {
        if (memberships.has(ferret.id) || ferret.parent === undefined) continue;
        const run = memberships.get(ferret.parent);
        if (run !== undefined && !excluded.has(`${ferret.id}:${run.task}:${String(run.generation)}`)) {
          memberships.set(ferret.id, run);
          grew = true;
        }
      }
      if (!grew) break;
    }
    for (const [id, membership] of memberships) {
      try {
        const found = roster.find(each => each.id === id);
        if (found === undefined) {
          this.deps.warn('a loop ferret could not be read during the update', { ferret: id });
          continue;
        }
        const activeRun = active.find(run => same(run, membership));
        if (activeRun === undefined) continue;
        if (!(await this.deps.store.member(id, membership)))
          await this.deps.store.admit({
            id,
            ...membership,
            project: activeRun.project,
            startedAt: Date.parse(found.createdAt),
            endedAt: found.state === 'stopped' ? Date.parse(found.stateAt) : null,
            live: found.state !== 'stopped',
          });
        // Repair may be queued behind a lifecycle operation. Money reads the durable members immediately.
        void this.boundedSettlement(`repair:${id}`, { ferret: id }, async () => {
          const missing = await this.deps.ferrets.refreshLoopRun?.(id as FerretId);
          const current = await this.deps.ferrets.get(id as FerretId);
          const member = await this.deps.store.member(id, membership);
          const latest = await this.deps.runs.get(membership.task);
          if (
            current === undefined ||
            member?.closed ||
            member?.detached ||
            latest?.state !== 'active' ||
            !same(latest, membership)
          )
            return;
          if (missing || current.loopRun === undefined) {
            await this.deps.ferrets.setLoopRun?.(current.id, membership);
            this.deps.warn('a missing run stamp was restored from the run’s member rows', { ferret: id });
          }
        });
        const repair = this.#settlements.get(`repair:${id}`)?.work;
        if (repair !== undefined) batch.push(repair);
      } catch {
        this.deps.warn('a loop ferret could not be stamped during the update', { ferret: id });
      }
    }
    return batch;
  }
}

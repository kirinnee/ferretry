/**
 * Moving a ferret that hit a limit — the pure half: who is a candidate, which login it may go to, and the
 * per-ferret ledger that keeps the Warden from moving anyone too often.
 *
 * THE OWNER'S RULES, AND WHERE EACH ONE LIVES:
 *
 * - On unless the owner wrote `autoMove.enabled: false`, and only for the triggers listed ({@link moveTriggers}).
 * - A non-empty `targets` is a HARD list: the ferret goes to a login on it or nowhere, however much room another login has
 *   ({@link rankMoveTargets}, {@link chooseFailoverTarget}).
 * - Only to a login of the SAME harness. A move is the move `fy move` makes, and crossing harnesses
 *   would be a conversion nobody asked for ({@link chooseMoveTarget}).
 * - Only to a login that is ready: an agent runtime, its CLI installed, signed in, not switched off, not
 *   holding spend, not out of quota. That is `fy recommend`'s own readiness check (`runtimeRefusal`), so a
 *   login the Warden moves onto is one `fy new` would start.
 * - Only to a login with at least `minHeadroomPercent` of its tightest window left ({@link headroomRefusal}): a
 *   login 99% used is ready by `fy recommend`'s reading, and still not a place to send a ferret that just ran dry.
 * - Never onto the login that ran out — a second runtime on the same login shares its quota and its budget.
 * - Never to another provider unless the owner named that login: "any ready login" stays within the provider
 *   ({@link providerOf}, which reads the login's DECLARED provider first).
 * - Never across pools, for EVERY trigger and even for a login the owner named: a login with no `pool` is never a target and
 *   its ferrets are never moved (fail closed), and `personal` never meets `work` ({@link poolRefusal}, the first check in
 *   `moveRefusal`).
 * - `login_ended` moves only ferrets of the `personal` pool; they are SPREAD over the personal logins ({@link pickSpread}) and
 *   never onto a login that has ended itself or is about to ({@link LOGIN_END_SKIP_MS}).
 * - At most `maxMovesPerHour` moves of one ferret an hour ({@link movesInLastHour}).
 *
 * A verdict the LLM Warden wrote that NAMES a login is held to the same rules ({@link chooseFailoverTarget}): a named
 * login that is refused falls back to the best candidate, or is refused with the reason.
 *
 * When no login qualifies, every one that was tried is named with its reason, in one line ({@link triedLine}),
 * so the owner can see at a glance what to fix.
 *
 * Pure: no IO, no clock, no globals.
 */

import {
  type FleetRuntimeView,
  type WardenAutoMoveTrigger,
  WardenAutoMoveTriggerSchema,
  type WardenConfig,
} from './protocol.ts';
import { z } from 'zod';
import { QUOTA_RANK, quotaOf } from './foreign.ts';
import { type PackFleetFacts, runtimeRefusal } from './foreign.ts';
import { instantMs, resetInstantMs } from './time.ts';
import { isTerminalStatus, WARDEN_LABEL, type WardenSessionView } from './types.ts';
import type { FleetCredentialView } from './foreign-pack.ts';

type HarnessKind = FleetRuntimeView['harness'];

const HOUR_MS = 60 * 60_000;

/** The triggers in effect: none while the Warden is off or moving is. */
export function moveTriggers(config: WardenConfig): ReadonlySet<WardenAutoMoveTrigger> {
  if (!config.enabled || !config.autoMove.enabled) return new Set();
  return new Set(config.autoMove.when);
}

/** One ferret the Warden may move, and why. */
export interface AutoMoveSubject {
  readonly id: string;
  /** The login it is on: the runtime's wrapper, as the session records it. */
  readonly agent: string;
  readonly harness: HarnessKind;
  readonly mode: 'auto' | 'interactive';
  readonly trigger: WardenAutoMoveTrigger;
  /** When the limit it sits on resets (epoch ms), as the ferret's state records it. Absent: no reset time was shown. */
  readonly resetAt?: number;
  /** `login_ended` only: the login that ended, and the sign-in counter it ended at (the key of every effect). */
  readonly loginId?: string;
  readonly signIn?: number;
}

/** A Warden, or anything a Warden started, is never moved: it is supervision, not work. */
function isWardenWork(view: WardenSessionView): boolean {
  return view.config.label?.trim() === WARDEN_LABEL || view.config.wardenLineage === true;
}

/** The ferrets sitting on a usage limit right now, when rate limits are a trigger. */
export function rateLimitedSubjects(
  fleet: readonly WardenSessionView[],
  config: WardenConfig,
): readonly AutoMoveSubject[] {
  if (!moveTriggers(config).has('rate_limited')) return [];
  return fleet.flatMap(view => {
    if (view.state.status !== 'rate_limited' || isWardenWork(view)) return [];
    const subject = subjectOf(view, 'rate_limited');
    return subject === undefined ? [] : [subject];
  });
}

/** A session as a subject, or `undefined` when it records no login or harness to move from. */
export function subjectOf(view: WardenSessionView, trigger: WardenAutoMoveTrigger): AutoMoveSubject | undefined {
  const { agent, harness } = view.config;
  if (agent === undefined || harness === undefined) return undefined;
  const resetAt = resetInstantMs(view.state.quota?.resetAt);
  return {
    id: view.config.id,
    agent,
    harness,
    mode: view.config.mode,
    trigger,
    ...(resetAt === undefined ? {} : { resetAt }),
  };
}

/**
 * The ferrets sitting on a login that has ENDED, when `login_ended` is a trigger. Dead is a LEVEL, not an edge: every
 * sweep re-reads the logins' `ended` fact, so a lost event is repaired on the next pass and nothing depends on replay. A
 * ferret that is stopped, finished, a Warden, or on a login the machine does not know is not a subject.
 */
export function loginEndedSubjects(
  fleet: readonly WardenSessionView[],
  config: WardenConfig,
  facts: PackFleetFacts,
): readonly AutoMoveSubject[] {
  if (!moveTriggers(config).has('login_ended')) return [];
  return fleet.flatMap(view => {
    if (isTerminalStatus(view.state.status) || isWardenWork(view)) return [];
    const subject = subjectOf(view, 'login_ended');
    if (subject === undefined) return [];
    const own = facts.runtimes.find(runtime => named(runtime, subject.agent));
    const ended = own === undefined ? undefined : credentialOf(own, facts)?.ended;
    if (own === undefined || ended === undefined) return [];
    return [{ ...subject, loginId: own.credential.id, signIn: ended.signIn }];
  });
}

/** The key every effect of one ferret's login ending is remembered under: ferret, login, sign-in counter. */
export const endKey = (ferret: string, login: string, signIn: number): string => `${ferret}|${login}|${String(signIn)}`;

// ── Where to ─────────────────────────────────────────────────────────────────────────────────────

/** The provider a harness's own login talks to: the catalog id the same provider reads as when catalogued. */
const NATIVE_PROVIDER: Readonly<Record<HarnessKind, string>> = { claude: 'anthropic', codex: 'openai' };

/**
 * Who serves a runtime's models. A login that reads a model catalog is that catalog's provider; a login of the
 * harness's own (signed in on the machine or in Ferretry) is the harness's provider; an environment login made
 * by hand is a provider of its own, which no other login shares — the safe reading of "we cannot tell".
 */
export function providerOf(runtime: FleetRuntimeView, facts?: PackFleetFacts): string {
  // A login that DECLARES its provider is that provider, whatever store it sits in: a Claude 1-year token (`store:
  // environment`) is Anthropic's, so it is an ordinary target for a Claude ferret.
  const declared = facts === undefined ? undefined : credentialOf(runtime, facts)?.provider;
  if (declared !== undefined) return declared;
  if (runtime.models !== undefined) return runtime.models.catalog.id;
  if (runtime.credential.store !== 'environment') return NATIVE_PROVIDER[runtime.harness];
  return `login:${runtime.credential.id}`;
}

/** A login that was considered and turned down, and why, in words the owner reads. */
export interface MoveTargetTried {
  readonly runtime: string;
  readonly why: string;
}

export type MoveTargetChoice =
  | { readonly kind: 'chosen'; readonly runtime: FleetRuntimeView; readonly tried: readonly MoveTargetTried[] }
  | { readonly kind: 'none'; readonly tried: readonly MoveTargetTried[] };

export interface MoveTargetInput {
  readonly source: { readonly agent: string; readonly harness: HarnessKind };
  readonly facts: PackFleetFacts;
  /** The owner's list, in order. Empty: any ready login of the same harness and provider. */
  readonly targets: readonly string[];
  /** The least share of its tightest window a target must have left, in percent. 0: no floor. */
  readonly minHeadroomPercent: number;
  /** What moves it. Absent (a verdict, a candidate list): the rules every trigger shares. */
  readonly trigger?: WardenAutoMoveTrigger;
}

/** The logins a ferret may move to, most headroom first, and every one turned down with its reason. */
export interface MoveTargets {
  readonly ready: readonly FleetRuntimeView[];
  readonly tried: readonly MoveTargetTried[];
}

const named = (runtime: FleetRuntimeView, name: string): boolean => runtime.name === name || runtime.wrapper === name;

/**
 * The login a ferret moves to, or none and why. An owner's list is tried in its order; "any login" takes the
 * ready ones with the most headroom first — the order `fy recommend` ranks them in.
 *
 * "Any login" stays quiet about runtimes nobody would expect it to try — the ferret's own, other harnesses,
 * terminal-only runtimes — and names every other one it turned down. A named login is always accounted for.
 */
export function chooseMoveTarget(input: MoveTargetInput): MoveTargetChoice {
  const { ready, tried } = rankMoveTargets(input);
  const chosen = ready[0];
  return chosen === undefined ? { kind: 'none', tried } : { kind: 'chosen', runtime: chosen, tried };
}

/** Every login the ferret may move to, in the order {@link chooseMoveTarget} takes them. */
export function rankMoveTargets(input: MoveTargetInput): MoveTargets {
  const { source, facts, targets, minHeadroomPercent } = input;
  const own = facts.runtimes.find(runtime => named(runtime, source.agent));
  const explicit = targets.length > 0;
  // Not a runtime here: neither its provider nor its login can be told, so not even a named target is safe — it
  // might share the very login that ran out.
  if (own === undefined)
    return {
      ready: [],
      tried: [
        { runtime: source.agent, why: 'it is not a runtime on this machine, so its login and provider are unknown' },
      ],
    };
  // The ferret's own login may not be moved off at all: no pool, or (for a login that ended) not a personal one.
  const sourceWhy = sourceRefusal(own, input.trigger, facts);
  if (sourceWhy !== undefined) return { ready: [], tried: [{ runtime: source.agent, why: sourceWhy }] };
  const tried: MoveTargetTried[] = [];
  const ready: FleetRuntimeView[] = [];
  const candidates: readonly (FleetRuntimeView | string)[] = explicit
    ? targets.map(name => facts.runtimes.find(runtime => named(runtime, name)) ?? name)
    : facts.runtimes.filter(runtime => runtime !== own && runtime.harness === source.harness);
  for (const candidate of candidates) {
    if (typeof candidate === 'string') {
      tried.push({ runtime: candidate, why: 'there is no runtime by that name on this machine' });
      continue;
    }
    const why = moveRefusal(candidate, {
      own,
      harness: source.harness,
      explicit,
      facts,
      minHeadroomPercent,
      ...(input.trigger === undefined ? {} : { trigger: input.trigger }),
    });
    if (why === undefined) ready.push(candidate);
    else tried.push({ runtime: candidate.name, why });
  }
  return { ready: explicit ? ready : ready.toSorted((left, right) => headroomOrder(left, right, facts)), tried };
}

/** A failover's choice: what {@link chooseMoveTarget} gives, and the login the verdict named when it was turned down. */
export type FailoverChoice =
  | (Extract<MoveTargetChoice, { kind: 'chosen' }> & { readonly refusedNamed?: MoveTargetTried })
  | Extract<MoveTargetChoice, { kind: 'none' }>;

/**
 * The login an LLM verdict's `MOVE (agent)` moves a ferret to. The named login goes through the rules every
 * automatic move goes through; if it is refused, the best login those rules allow takes its place, and if there is
 * none the move is refused with every reason. A verdict names a login on a belief about its quota; only the machine's
 * own facts say it is true.
 */
export function chooseFailoverTarget(input: MoveTargetInput & { readonly named: string }): FailoverChoice {
  const { named: name, ...rest } = input;
  const fallback = chooseMoveTarget(rest);
  const own = rest.facts.runtimes.find(runtime => named(runtime, rest.source.agent));
  if (own === undefined) return fallback;
  // A ferret whose own login names no pool is not moved by anything, a verdict included.
  const sourceWhy = sourceRefusal(own, undefined, rest.facts);
  if (sourceWhy !== undefined) return { kind: 'none', tried: [{ runtime: rest.source.agent, why: sourceWhy }] };
  const runtime = rest.facts.runtimes.find(candidate => named(candidate, name));
  const listed = runtime !== undefined && rest.targets.some(target => named(runtime, target));
  const why =
    runtime === undefined
      ? 'there is no runtime by that name on this machine'
      : rest.targets.length > 0 && !listed
        ? 'it is not in the autoMove.targets the owner set'
        : moveRefusal(runtime, {
            own,
            harness: rest.source.harness,
            explicit: listed,
            facts: rest.facts,
            minHeadroomPercent: rest.minHeadroomPercent,
          });
  if (why === undefined) return { kind: 'chosen', runtime: runtime as FleetRuntimeView, tried: fallback.tried };
  const refused = { runtime: runtime?.name ?? name, why };
  const tried = [refused, ...fallback.tried.filter(entry => entry.runtime !== refused.runtime)];
  return fallback.kind === 'chosen'
    ? { kind: 'chosen', runtime: fallback.runtime, tried, refusedNamed: refused }
    : { kind: 'none', tried };
}

function moveRefusal(
  runtime: FleetRuntimeView,
  context: {
    readonly own: FleetRuntimeView;
    readonly harness: HarnessKind;
    readonly explicit: boolean;
    readonly facts: PackFleetFacts;
    readonly minHeadroomPercent: number;
    readonly trigger?: WardenAutoMoveTrigger;
  },
): string | undefined {
  const { own, harness, explicit, facts, minHeadroomPercent, trigger } = context;
  // FIRST, before anything the owner's own naming could short-circuit, and for every trigger and every caller.
  const pool = poolRefusal(own, runtime, facts);
  if (pool !== undefined) return pool;
  if (runtime === own) return 'it is the login the ferret is on';
  if (runtime.harness !== harness) return `it runs ${runtime.harness}, not ${harness}`;
  if (runtime.credential.id === own.credential.id)
    return `it shares the login ${own.credential.id}, the one that ran out`;
  if (!explicit && providerOf(runtime, facts) !== providerOf(own, facts))
    return `another provider (${providerOf(runtime, facts)}), which only a named target may reach`;
  if (trigger === 'login_ended') {
    const soon = nearEndRefusal(runtime, facts);
    if (soon !== undefined) return soon;
  }
  return runtimeRefusal(runtime, undefined, facts)?.message ?? headroomRefusal(runtime, facts, minHeadroomPercent);
}

/** The login row a runtime runs on, when Logins listed it. */
const credentialOf = (runtime: FleetRuntimeView, facts: PackFleetFacts): FleetCredentialView | undefined =>
  facts.credentials.find(credential => credential.id === runtime.credential.id);

/**
 * THE POOL GUARD. Both ends must name a pool and it must be the same one: a login with no `pool` is never a target and
 * its ferrets are never moved (fail closed), and `personal` and `work` never meet. It speaks for a login the owner named
 * too — naming is not naming a pool.
 */
function poolRefusal(own: FleetRuntimeView, target: FleetRuntimeView, facts: PackFleetFacts): string | undefined {
  const from = credentialOf(own, facts)?.pool;
  const to = credentialOf(target, facts)?.pool;
  if (to === undefined) return `its login (${target.credential.id}) names no pool (personal or work)`;
  // A source with no pool never matches a target's pool, so it fails closed here too (callers refuse it earlier, with its own sentence).
  if (from !== to)
    return `it is in the ${to} pool and the ferret's login is in the ${from ?? 'no'} pool; pools never mix`;
  return undefined;
}

/**
 * Why a ferret on THIS login is not moved at all, or `undefined`. A login with no pool moves nobody; a login that ended
 * moves only a ferret of the `personal` pool (a work ferret's owner is told, and it waits for the sign-in).
 */
function sourceRefusal(
  own: FleetRuntimeView,
  trigger: WardenAutoMoveTrigger | undefined,
  facts: PackFleetFacts,
): string | undefined {
  const pool = credentialOf(own, facts)?.pool;
  if (pool === undefined)
    return `its login (${own.credential.id}) names no pool (personal or work), so the Warden moves nothing off it`;
  if (trigger === 'login_ended' && pool !== 'personal')
    return `its login (${own.credential.id}) is in the ${pool} pool, whose ferrets are never moved automatically when a login ends`;
  return undefined;
}

/** A target whose sign-in ends this soon is skipped when ferrets are spread (3 days). */
const LOGIN_END_SKIP_MS = 3 * 24 * HOUR_MS;

function nearEndRefusal(runtime: FleetRuntimeView, facts: PackFleetFacts): string | undefined {
  const end = instantMs(credentialOf(runtime, facts)?.expectedEndAt);
  const now = instantMs(facts.now);
  if (end === undefined || now === undefined || end - now >= LOGIN_END_SKIP_MS) return undefined;
  return `its sign-in is expected to end within 3 days (${new Date(end).toISOString()})`;
}

/**
 * Spread ferrets over the logins that may take them: weighted round-robin by headroom (the highest-averages rule — the
 * next ferret goes where `(placed + 1) / weight` is smallest), so equal logins share evenly and a roomier one takes more.
 * A login whose usage was never measured (a token login: no usage read) ranks LAST — it only wins a tie — and weighs as
 * much as the least-roomy measured login, so it still gets its share. `placed` counts what this wave already sent where.
 */
export function pickSpread(
  ready: readonly FleetRuntimeView[],
  facts: PackFleetFacts,
  placed: ReadonlyMap<string, number>,
): FleetRuntimeView | undefined {
  const measuredLeft = ready.map(runtime => quotaOfRuntime(runtime, facts).leftPercent);
  const known = measuredLeft.filter((left): left is number => left !== undefined).map(left => Math.max(1, left));
  const fallback = known.length === 0 ? 50 : Math.min(...known);
  const rows = ready.map((runtime, index) => {
    const left = measuredLeft[index];
    return {
      runtime,
      measured: left !== undefined,
      weight: left === undefined ? fallback : Math.max(1, left),
      count: placed.get(runtime.wrapper) ?? 0,
    };
  });
  return rows.toSorted(
    (a, b) =>
      (a.count + 1) * b.weight - (b.count + 1) * a.weight ||
      Number(b.measured) - Number(a.measured) ||
      b.weight - a.weight ||
      a.runtime.name.localeCompare(b.runtime.name),
  )[0]?.runtime;
}

/**
 * Why a ready login is still not a place to move to: less than `minHeadroomPercent` of its tightest window left.
 * A login whose usage was never measured has no share to be short of, as `fy recommend` reads it.
 */
export function headroomRefusal(
  runtime: FleetRuntimeView,
  facts: PackFleetFacts,
  minPercent: number,
): string | undefined {
  const { leftPercent, summary } = quotaOfRuntime(runtime, facts);
  if (minPercent <= 0 || leftPercent === undefined || leftPercent >= minPercent) return undefined;
  return `only ${leftPercent}% is left (${summary}), under the ${minPercent}% the Warden settings require (autoMove.minHeadroomPercent)`;
}

const quotaOfRuntime = (runtime: FleetRuntimeView, facts: PackFleetFacts) =>
  quotaOf(
    facts.credentials.find(credential => credential.id === runtime.credential.id),
    facts.now,
    facts.paneLimits?.get(runtime.credential.id),
  );

/** Most headroom first: the band, then the share left; unmeasured counts as all of it, as `fy recommend` reads it. */
function headroomOrder(left: FleetRuntimeView, right: FleetRuntimeView, facts: PackFleetFacts): number {
  const a = quotaOfRuntime(left, facts);
  const b = quotaOfRuntime(right, facts);
  return QUOTA_RANK[a.state] - QUOTA_RANK[b.state] || (b.leftPercent ?? 100) - (a.leftPercent ?? 100);
}

/** Every login tried and why, in one line: what the owner is told when there was nowhere to go. */
export function triedLine(tried: readonly MoveTargetTried[]): string {
  if (tried.length === 0) return 'No other login of the same harness is set up on this machine.';
  return `Tried ${tried.map(entry => `${entry.runtime} (${entry.why})`).join('; ')}.`;
}

// ── The ledger ───────────────────────────────────────────────────────────────────────────────────

/** What the Warden remembers about one ferret it moved, asked or held. */
export interface AutoMoveSessionMemory {
  /** When it was moved, within the last hour. */
  readonly moves: readonly string[];
  /** It was asked to stop its background jobs, and is being given time to. */
  readonly asked?: {
    readonly at: string;
    readonly trigger: WardenAutoMoveTrigger;
    readonly from: string;
  };
  /** The last reason it was held for the owner ({@link autoMoveHoldKey}): a standing reason is told once. */
  readonly held?: string;
  /** The limit reset (an ISO instant) this ferret was already resumed at: one automatic resume per reset. */
  readonly resumed?: string;
  /**
   * The reset (an ISO instant) a ferret with nowhere to go is waiting for. Ferrets stops reporting a pane limit the
   * moment its reset passes, so this is how the Warden finds the ferret again then ({@link waitingFerrets}).
   */
  readonly waiting?: string;
}

/**
 * One ferret's login ending, keyed `ferret|login|signIn` ({@link endKey}). TWO-PHASE: `intent` is written BEFORE the move
 * and `done` after it, so a daemon that dies between the two is found out on the next sweep (a ferret still on the dead
 * login is moved again, to the recorded target; one that already left is closed). `parked` is a ferret left where it is
 * (a work-pool ferret, or no login to take it): it resumes on its own login once that is signed in again.
 */
export interface LoginEndRecord {
  readonly ferret: string;
  readonly login: string;
  readonly signIn: number;
  /** The login the ferret was on, as its session records it (the runtime's wrapper). */
  readonly agent: string;
  readonly phase: 'intent' | 'done' | 'parked';
  /** `intent` and `done`: the wrapper it was (to be) moved to. */
  readonly to?: string;
  readonly at: string;
}

export interface AutoMoveMemory {
  readonly sessions: Readonly<Record<string, AutoMoveSessionMemory>>;
  /** Login-ended episodes by {@link endKey}. Absent: none. */
  readonly ends?: Readonly<Record<string, LoginEndRecord>>;
}

export const withEnd = (memory: AutoMoveMemory, key: string, record: LoginEndRecord): AutoMoveMemory => ({
  ...memory,
  ends: { ...memory.ends, [key]: record },
});

export const withoutEnd = (memory: AutoMoveMemory, key: string): AutoMoveMemory => {
  const { [key]: _gone, ...rest } = memory.ends ?? {};
  return { ...memory, ends: rest };
};

export const EMPTY_AUTO_MOVE_MEMORY: AutoMoveMemory = { sessions: {} };

const memoryOf = (memory: AutoMoveMemory, sessionId: string): AutoMoveSessionMemory =>
  memory.sessions[sessionId] ?? { moves: [] };

export function withSession(
  memory: AutoMoveMemory,
  sessionId: string,
  change: (session: AutoMoveSessionMemory) => AutoMoveSessionMemory,
): AutoMoveMemory {
  return { ...memory, sessions: { ...memory.sessions, [sessionId]: change(memoryOf(memory, sessionId)) } };
}

export function sessionMemory(memory: AutoMoveMemory, sessionId: string): AutoMoveSessionMemory {
  return memoryOf(memory, sessionId);
}

/** The ferrets remembered as waiting for a limit to reset: the ones to look at again once Ferrets stops showing it. */
export function waitingFerrets(memory: AutoMoveMemory): readonly string[] {
  return Object.entries(memory.sessions).flatMap(([id, session]) => (session.waiting === undefined ? [] : [id]));
}

const recent = (moves: readonly string[], nowMs: number): readonly string[] =>
  moves.filter(at => nowMs - (instantMs(at) ?? 0) < HOUR_MS);

export function movesInLastHour(memory: AutoMoveMemory, sessionId: string, nowMs: number): number {
  return recent(memoryOf(memory, sessionId).moves, nowMs).length;
}

/** A move made now: counted, and whatever it was waiting on or held for is over. */
export function recordMove(memory: AutoMoveMemory, sessionId: string, nowMs: number): AutoMoveMemory {
  return withSession(memory, sessionId, session => ({
    moves: [...recent(session.moves, nowMs), new Date(nowMs).toISOString()],
  }));
}

/** Forget ferrets that are gone and moves past the hour; an entry with nothing left in it goes too. */
export function pruneAutoMoveMemory(memory: AutoMoveMemory, live: ReadonlySet<string>, nowMs: number): AutoMoveMemory {
  const sessions: Record<string, AutoMoveSessionMemory> = {};
  for (const [id, session] of Object.entries(memory.sessions)) {
    if (!live.has(id)) continue;
    const moves = recent(session.moves, nowMs);
    if (
      moves.length === 0 &&
      session.asked === undefined &&
      session.held === undefined &&
      session.resumed === undefined &&
      session.waiting === undefined
    )
      continue;
    sessions[id] = { ...session, moves };
  }
  // A finished episode is remembered a day (a replay of the same key must find it); every other one while its ferret lives.
  const ends = Object.fromEntries(
    Object.entries(memory.ends ?? {}).filter(
      ([, end]) => live.has(end.ferret) && (end.phase !== 'done' || nowMs - (instantMs(end.at) ?? 0) < 24 * HOUR_MS),
    ),
  );
  return { sessions, ...(Object.keys(ends).length === 0 ? {} : { ends }) };
}

/** Why a ferret was held, as a key: the same trigger, login and reason is one episode, told once. */
export function autoMoveHoldKey(subject: Pick<AutoMoveSubject, 'trigger' | 'agent'>, reason: string): string {
  return `${subject.trigger}|${subject.agent}|${reason}`;
}

/** Whether the ferret's ask to stop its jobs has had its time. */
export function askExpired(
  asked: NonNullable<AutoMoveSessionMemory['asked']>,
  waitMinutes: number,
  nowMs: number,
): boolean {
  return nowMs - (instantMs(asked.at) ?? 0) >= waitMinutes * 60_000;
}

const Instant = z.string().min(1);

const LoginEndRecordSchema = z.object({
  ferret: z.string().min(1),
  login: z.string().min(1),
  signIn: z.number().int().nonnegative(),
  agent: z.string().min(1),
  phase: z.enum(['intent', 'done', 'parked']),
  to: z.string().min(1).optional(),
  at: Instant,
});

const AutoMoveMemorySchema = z.object({
  ends: z.record(z.string(), LoginEndRecordSchema).optional(),
  sessions: z.record(
    z.string(),
    z.object({
      moves: z.array(Instant).default([]),
      asked: z.object({ at: Instant, trigger: WardenAutoMoveTriggerSchema, from: z.string().min(1) }).optional(),
      held: z.string().min(1).optional(),
      resumed: z.string().min(1).optional(),
      waiting: z.string().min(1).optional(),
    }),
  ),
});

/**
 * The ledger a stored document means: absent is a fresh ledger, and anything that is not a ledger is `undefined`
 * — the caller says so out loud rather than silently forgetting who was moved.
 */
export function parseAutoMoveMemory(value: unknown): AutoMoveMemory | undefined {
  if (value === undefined || value === null) return EMPTY_AUTO_MOVE_MEMORY;
  const parsed = AutoMoveMemorySchema.safeParse(value);
  return parsed.success ? (parsed.data as AutoMoveMemory) : undefined;
}

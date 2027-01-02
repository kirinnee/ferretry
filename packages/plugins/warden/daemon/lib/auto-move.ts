/**
 * Moving a ferret that hit a limit — the pure half: who is a candidate, which login it may go to, and the
 * per-ferret ledger that keeps the Warden from moving anyone too often.
 *
 * THE OWNER'S RULES, AND WHERE EACH ONE LIVES:
 *
 * - On unless the owner wrote `autoMove.enabled: false`, and only for the triggers listed ({@link moveTriggers}).
 * - A non-empty `targets` is a HARD list: the ferret goes to a login on it or nowhere, however much room another login has
 *   ({@link rankMoveTargets}, {@link chooseFailoverTarget}).
 * - Only to a login of the SAME harness. A move is the move `fy ferret move` makes, and crossing harnesses
 *   would be a conversion nobody asked for ({@link chooseMoveTarget}).
 * - Only to a login that is ready: an agent runtime, its CLI installed, signed in, not switched off, not
 *   holding spend, not out of quota. That is `fy recommend`'s own readiness check (`runtimeRefusal`), so a
 *   login the Warden moves onto is one `fy new` would start.
 * - Only to a login with at least `minHeadroomPercent` of its tightest window left ({@link headroomRefusal}): a
 *   login 99% used is ready by `fy recommend`'s reading, and still not a place to send a ferret that just ran dry.
 * - Never onto the login that ran out — a second runtime on the same login shares its quota and its budget.
 * - Never to another provider unless the owner named that login: "any ready login" stays within the provider
 *   ({@link providerOf}, which reads the login's DECLARED provider first).
 * - A move to a DIFFERENT login is made by the Warden alone ONLY when BOTH logins are "allowed for automatic
 *   moves" (`auto-move-allowed.ts`); any other pair is PROPOSED to the owner as an approval (`auto-move-service.ts`), and
 *   made only once they approve.
 * - `login_ended` ferrets are SPREAD over the logins that can take them ({@link pickSpread}), never onto a login that has
 *   ended itself or is about to ({@link LOGIN_END_SKIP_MS}).
 * - At most `maxMovesPerHour` moves of one ferret an hour ({@link movesInLastHour}).
 *
 * A verdict the LLM Warden wrote that NAMES a login is held to the same rules ({@link chooseFailoverTarget}): a named
 * login that is refused falls back to the best candidate, or is refused with the reason. A named login with no fresh usage
 * reading gives way to a measured one with room, and is taken only when no measured login can take the ferret.
 *
 * A login with no FRESH usage reading (older than `staleAfterMs`, or never read) is UNKNOWN, and unknown is never guessed:
 * it is not "100% left" and not "0%". It ranks below every login with a measured reading ({@link headroomOrder},
 * {@link pickSpread}), and is moved onto only when no measured login can take the ferret, with the reason
 * ({@link noFreshReading}) said alongside.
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
import type { NearLimit } from './auto-move-near.ts';
import { AtWorkSchema, FailedMovesSchema, LaunchReadHoldSchema, MoveRetrySchema } from './move-retry-state.ts';
import { moveEffortRefusal } from './move-effort.ts';
import { QUOTA_RANK, quotaOf } from './foreign.ts';
import { type PackFleetFacts, runtimeRefusal } from './foreign.ts';
import { instantMs, pacificOf, resetInstantMs } from './time.ts';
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
  /** The ferret's recorded model; another login must offer this exact model. */
  readonly model?: string;
  readonly effort?: string;
  readonly mode: 'auto' | 'interactive';
  /** The ferret's callsign, when it has one (what a person reads instead of its id). */
  readonly name?: string;
  /** The ferret that started it, when it is a helper. */
  readonly lead?: string;
  readonly trigger: WardenAutoMoveTrigger;
  /** When the limit it sits on resets (epoch ms), as the ferret's state records it. Absent: no reset time was shown. */
  readonly resetAt?: number;
  /** `login_ended` only: the login that ended, and the sign-in counter it ended at (the key of every effect). */
  readonly loginId?: string;
  readonly signIn?: number;
  /** It stands DEAD on a login a move of the Warden's landed on and that did not start: it was moved there seconds ago, and that is no reason to wait. */
  readonly struck?: true;
  /** `rate_limited` only, before the cut: its login is NEAR its limit (`auto-move-near.ts`). Absent: it sits on a limit. */
  readonly near?: NearLimit;
  /** `near` only: it is in the middle of a turn, and is moved at a break between two steps (`auto-move-working.ts`). Absent: it rests. */
  readonly working?: true;
}

/** A Warden, or anything a Warden started, is never moved: it is supervision, not work. */
export function isWardenWork(view: WardenSessionView): boolean {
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
    ...(view.config.model === undefined ? {} : { model: view.config.model }),
    mode: view.config.mode,
    ...(view.config.teammate === undefined ? {} : { name: view.config.teammate }),
    ...(view.config.parent === undefined ? {} : { lead: view.config.parent }),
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
    const own = facts.runtimes.find(runtime => runtimeNamed(runtime, subject.agent));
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
  | {
      readonly kind: 'chosen';
      readonly runtime: FleetRuntimeView;
      readonly tried: readonly MoveTargetTried[];
      /** Set when the login chosen has no fresh usage reading ({@link noFreshReading}): the reason it was chosen anyway. */
      readonly reading?: string;
    }
  | { readonly kind: 'none'; readonly tried: readonly MoveTargetTried[] };

export interface MoveTargetInput {
  readonly source: {
    readonly agent: string;
    readonly harness: HarnessKind;
    readonly model?: string;
    readonly effort?: string;
  };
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

export const runtimeNamed = (runtime: Pick<FleetRuntimeView, 'name' | 'wrapper'>, name: string): boolean =>
  runtime.name === name || runtime.wrapper === name;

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
  if (chosen === undefined) return { kind: 'none', tried };
  const reading = noFreshReading(chosen, input.facts);
  return { kind: 'chosen', runtime: chosen, tried, ...(reading === undefined ? {} : { reading }) };
}

/** Every login the ferret may move to, in the order {@link chooseMoveTarget} takes them. */
export function rankMoveTargets(input: MoveTargetInput): MoveTargets {
  const { source, facts, targets, minHeadroomPercent } = input;
  const own = facts.runtimes.find(runtime => runtimeNamed(runtime, source.agent));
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
  const tried: MoveTargetTried[] = [];
  const ready: FleetRuntimeView[] = [];
  const candidates: readonly (FleetRuntimeView | string)[] = explicit
    ? targets.map(name => facts.runtimes.find(runtime => runtimeNamed(runtime, name)) ?? name)
    : facts.runtimes.filter(runtime => runtime !== own && runtime.harness === source.harness);
  for (const candidate of candidates) {
    if (typeof candidate === 'string') {
      tried.push({ runtime: candidate, why: 'there is no runtime by that name on this machine' });
      continue;
    }
    const why = moveRefusal(candidate, {
      own,
      harness: source.harness,
      ...(source.model === undefined ? {} : { model: source.model }),
      ...(source.effort === undefined ? {} : { effort: source.effort }),
      explicit,
      facts,
      minHeadroomPercent,
      ...(input.trigger === undefined ? {} : { trigger: input.trigger }),
    });
    if (why === undefined) ready.push(candidate);
    else tried.push({ runtime: candidate.name, why });
  }
  // An owner's list keeps its order among the logins with a fresh reading and among those without, but a login with no
  // fresh reading never goes ahead of one that has.
  return { ready: ready.toSorted((left, right) => headroomOrder(left, right, facts, explicit)), tried };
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
  const own = rest.facts.runtimes.find(runtime => runtimeNamed(runtime, rest.source.agent));
  if (own === undefined) return fallback;
  const runtime = rest.facts.runtimes.find(candidate => runtimeNamed(candidate, name));
  const listed = runtime !== undefined && rest.targets.some(target => runtimeNamed(runtime, target));
  const why =
    runtime === undefined
      ? 'there is no runtime by that name on this machine'
      : rest.targets.length > 0 && !listed
        ? 'it is not in the autoMove.targets the owner set'
        : moveRefusal(runtime, {
            own,
            harness: rest.source.harness,
            ...(rest.source.model === undefined ? {} : { model: rest.source.model }),
            ...(rest.source.effort === undefined ? {} : { effort: rest.source.effort }),
            explicit: listed,
            facts: rest.facts,
            minHeadroomPercent: rest.minHeadroomPercent,
          });
  if (why === undefined) {
    const reading = noFreshReading(runtime as FleetRuntimeView, rest.facts);
    // A login with no fresh reading is not known to have room, so a measured one with room goes ahead of it — as it does
    // for every other move ({@link headroomOrder}). The named one is taken only when nothing measured can take the ferret.
    if (reading !== undefined && fallback.kind === 'chosen' && fallback.reading === undefined) {
      const turnedDown = {
        runtime: (runtime as FleetRuntimeView).name,
        why: `${reading}, and a measured login with room was preferred`,
      };
      return {
        ...fallback,
        tried: [turnedDown, ...fallback.tried.filter(entry => entry.runtime !== turnedDown.runtime)],
        refusedNamed: turnedDown,
      };
    }
    return {
      kind: 'chosen',
      runtime: runtime as FleetRuntimeView,
      tried: fallback.tried,
      ...(reading === undefined ? {} : { reading }),
    };
  }
  const refused = { runtime: runtime?.name ?? name, why };
  const tried = [refused, ...fallback.tried.filter(entry => entry.runtime !== refused.runtime)];
  return fallback.kind === 'chosen'
    ? {
        kind: 'chosen',
        runtime: fallback.runtime,
        tried,
        refusedNamed: refused,
        ...(fallback.reading === undefined ? {} : { reading: fallback.reading }),
      }
    : { kind: 'none', tried };
}

function moveRefusal(
  runtime: FleetRuntimeView,
  context: {
    readonly own: FleetRuntimeView;
    readonly harness: HarnessKind;
    readonly model?: string;
    readonly effort?: string;
    readonly explicit: boolean;
    readonly facts: PackFleetFacts;
    readonly minHeadroomPercent: number;
    readonly trigger?: WardenAutoMoveTrigger;
  },
): string | undefined {
  const { own, harness, explicit, facts, minHeadroomPercent, trigger } = context;
  if (runtime === own) return 'it is the login the ferret is on';
  if (runtime.harness !== harness) return `it runs ${runtime.harness}, not ${harness}`;
  if (runtime.credential.id === own.credential.id) return `it shares the login ${own.credential.id}`;
  if (!explicit && providerOf(runtime, facts) !== providerOf(own, facts))
    return `another provider (${providerOf(runtime, facts)}), which only a named target may reach`;
  if (trigger === 'login_ended') {
    const soon = nearEndRefusal(runtime, facts);
    if (soon !== undefined) return soon;
  }
  const { model } = context;
  // A move keeps the model exactly, so a login counts only on positive evidence (the target lists it and it is available).
  if (model === undefined) return 'the model the ferret runs on is not known, so no login can be shown to offer it';
  return (
    runtimeRefusal(runtime, model, facts)?.message ??
    (listsModel(runtime, model) ? undefined : `${runtime.name} does not list ${model} as available`) ??
    moveEffortRefusal(runtime, model, context.effort) ??
    headroomRefusal(runtime, facts, minHeadroomPercent)
  );
}

/** Whether a login LISTS the model, as the exact id and available: a custom-ids catalog or an unavailable row is no evidence. */
function listsModel(runtime: FleetRuntimeView, model: string): boolean {
  if (runtime.models !== undefined)
    return runtime.models.choices.some(choice => choice.id === model && choice.available === true);
  return (
    runtime.modelSet.source === 'model-set' &&
    (runtime.modelSet.models ?? []).some(entry => entry.id === model && entry.available === true)
  );
}

/** The login row a runtime runs on, when Logins listed it. */
const credentialOf = (runtime: FleetRuntimeView, facts: PackFleetFacts): FleetCredentialView | undefined =>
  facts.credentials.find(credential => credential.id === runtime.credential.id);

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
 * A login with no fresh reading (a token login with no usage read, or a reading older than `staleAfterMs`) is UNKNOWN and is
 * not guessed at: it takes a ferret only when no ready login has a measured reading, and then they share evenly.
 * `placed` counts what this wave already sent to each login, by its credential's id: two runtimes of one login share its room.
 */
export function pickSpread(
  ready: readonly FleetRuntimeView[],
  facts: PackFleetFacts,
  placed: ReadonlyMap<string, number>,
): FleetRuntimeView | undefined {
  const measuredLeft = ready.map(runtime => quotaOfRuntime(runtime, facts).leftPercent);
  const anyMeasured = measuredLeft.some(left => left !== undefined);
  const rows = ready.flatMap((runtime, index) => {
    const left = measuredLeft[index];
    if (anyMeasured && left === undefined) return [];
    return [{ runtime, weight: Math.max(1, left ?? 1), count: placed.get(runtime.credential.id) ?? 0 }];
  });
  return rows.toSorted(
    (a, b) =>
      (a.count + 1) * b.weight - (b.count + 1) * a.weight ||
      b.weight - a.weight ||
      a.runtime.name.localeCompare(b.runtime.name),
  )[0]?.runtime;
}

/**
 * Why a ready login is still not a place to move to: less than `minHeadroomPercent` of its tightest window left.
 * A login with no fresh reading is not guessed to have room: it passes here and ranks below every measured login
 * ({@link noFreshReading}) — unless its old reading already proves it has too little (a ceiling, `atMostLeftPercent`),
 * which refuses it however old the reading is.
 */
export function headroomRefusal(
  runtime: FleetRuntimeView,
  facts: PackFleetFacts,
  minPercent: number,
): string | undefined {
  const { leftPercent, atMostLeftPercent, summary } = quotaOfRuntime(runtime, facts);
  const required = `under the ${minPercent}% the Warden settings require (autoMove.minHeadroomPercent)`;
  if (minPercent <= 0) return undefined;
  if (leftPercent !== undefined)
    return leftPercent >= minPercent ? undefined : `only ${leftPercent}% is left (${summary}), ${required}`;
  // An old reading is a ceiling: it cannot prove room, but it can prove there is too little.
  if (atMostLeftPercent === undefined || atMostLeftPercent >= minPercent) return undefined;
  return `at most ${atMostLeftPercent}% can be left (${summary}), ${required}`;
}

const quotaOfRuntime = (runtime: FleetRuntimeView, facts: PackFleetFacts) =>
  quotaOf(
    facts.credentials.find(credential => credential.id === runtime.credential.id),
    facts.now,
    facts.paneLimits?.get(runtime.credential.id),
    facts.staleAfterMs,
  );

/**
 * Why a login's usage is not a number right now ("no fresh reading: unknown (last read 4 min ago)"), or `undefined` when it
 * is one. This is what a move onto such a login records: it was chosen because nothing measured could take the ferret.
 */
export function noFreshReading(runtime: FleetRuntimeView, facts: PackFleetFacts): string | undefined {
  const quota = quotaOfRuntime(runtime, facts);
  return quota.state === 'unknown' ? `no fresh reading: ${quota.summary}` : undefined;
}

/**
 * Most headroom first: the band, then the share left. A login with no fresh reading is unknown and goes after every
 * measured one; two unknown ones tie. An owner's list ({`keepOrder`}) is otherwise left in the owner's order.
 */
function headroomOrder(
  left: FleetRuntimeView,
  right: FleetRuntimeView,
  facts: PackFleetFacts,
  keepOrder: boolean,
): number {
  const a = quotaOfRuntime(left, facts);
  const b = quotaOfRuntime(right, facts);
  if (keepOrder) return Number(a.state === 'unknown') - Number(b.state === 'unknown');
  return QUOTA_RANK[a.state] - QUOTA_RANK[b.state] || (b.leftPercent ?? 0) - (a.leftPercent ?? 0);
}

/** What is said when there was no other login to try. */
export const NO_OTHER_LOGINS = 'No other login of the same kind is set up on this machine.';

/** Every login tried and why, in one line: what the owner is told when there was nowhere to go. */
export function triedLine(tried: readonly MoveTargetTried[], nowMs?: number): string {
  if (tried.length === 0) return NO_OTHER_LOGINS;
  const line = `Tried ${tried.map(entry => `${entry.runtime} (${entry.why})`).join('; ')}.`;
  return nowMs === undefined ? line : readableTried(line, nowMs);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** What a person reads of a refusal: "has hit" (not "is hit") and a time in Pacific time, as every other time the Warden shows (the pack writes UTC, for ferrets). */
export function readableTried(text: string, nowMs: number): string {
  const year = new Date(nowMs).getUTCFullYear();
  return text
    .replaceAll(' is hit ', ' has hit ')
    .replace(
      /until (?:([A-Z][a-z]{2}) (\d{1,2}) )?(\d{2}):(\d{2})Z/gu,
      (whole, month?: string, day?: string, h?: string, m?: string) => {
        const at = new Date(nowMs);
        const index = month === undefined ? at.getUTCMonth() : MONTHS.indexOf(month);
        if (index < 0 || h === undefined || m === undefined) return whole;
        const instant = Date.UTC(year, index, day === undefined ? at.getUTCDate() : Number(day), Number(h), Number(m));
        return `until ${pacificOf(instant)}`;
      },
    );
}

// ── The ledger ───────────────────────────────────────────────────────────────────────────────────

const STOPPED_JOBS_KEPT = 20;
const STOPPED_COMMAND_KEPT = 2_000;
/** The jobs a ferret must still hear of (masked, bounded): what it takes to name each and start it again. */
const StoppedJobsSchema = z
  .array(
    z.object({
      pid: z.number().int().positive(),
      command: z.string().min(1).max(STOPPED_COMMAND_KEPT),
      /** The command is not what was run: a secret in it was taken out. */
      masked: z.literal(true).optional(),
    }),
  )
  .max(STOPPED_JOBS_KEPT);

export type StoppedJob = z.infer<typeof StoppedJobsSchema>[number];

/** What the Warden remembers about one ferret it moved, asked or held. */
export interface AutoMoveSessionMemory {
  /** When it was moved, within the last hour. */
  readonly moves: readonly string[];
  /** It was asked to stop its background jobs, and is being given time to. */
  readonly asked?: {
    readonly at: string;
    readonly trigger: WardenAutoMoveTrigger;
    readonly from: string;
    /** When the limit it began at ends (epoch milliseconds), where that is known. */
    readonly reset?: number;
    /** Since when the looks find the ferret at work, and so at no limit: see `settle`. */
    readonly away?: number;
  };
  /**
   * Jobs the Warden stopped to move it, that it was NOT TOLD of yet: kept until the words that name them went out with a move or a
   * resume, so a move that is refused after the stop, or a daemon that dies in between, never leaves the ferret waiting for a dead job.
   */
  readonly stoppedJobs?: z.infer<typeof StoppedJobsSchema>;
  /** The current live-confirmed stay; an approval must belong to it before it can authorize a move. */
  readonly stay?: { readonly from: string; readonly since: string };
  /** The limit episode whose permanent No was last explained in Activity. */
  readonly vetoTold?: string;
  /** The last reason it was held for the owner ({@link autoMoveHoldKey}): a standing reason is told once. */
  readonly held?: string;
  readonly retry?: z.infer<typeof MoveRetrySchema>;
  readonly failedMoves?: z.infer<typeof FailedMovesSchema>;
  readonly launchReadHold?: z.infer<typeof LaunchReadHoldSchema>;
  /** Its move was refused because a turn of its own was running: nobody was told, and the next look tries again. */
  readonly atWork?: z.infer<typeof AtWorkSchema>;
  /**
   * The owner was asked to approve moving it off `from` (an open or rejected proposal): "respect the No". Its OWN field,
   * because `held` is overwritten by later holds. This cache follows the live source; Asks remains authoritative across stays and never expires a No.
   */
  readonly proposed?: {
    readonly at: string;
    /** The exact durable Asks row, and its original raise time (at), recovered after a lost ledger write. */
    readonly askId?: string;
    /** The exact idempotent raise, persisted before Asks is called. */
    readonly raiseKey?: string;
    readonly because?: string;
    readonly reading?: string;
    readonly rejectedAt?: string;
    /** Since when its ferret has worked without reading "at its limit" again (an ISO instant); five minutes of it are the proof that the limit is over. */
    readonly workedSince?: string;
    /** On the card drawn after a move failed: the instant the login it left fills again. At a look after it the card is drawn once more, with "put it back" as a pick. */
    readonly fullUntil?: string;
    /** Written down WITH the question when it was asked: its ferret stood AT its limit (not only near it). Only such a question is taken back when the limit is over. */
    readonly atLimit?: true;
    /** What asked: a trigger, or `verdict` (an investigation's MOVE, which is not tied to a limit). */
    readonly trigger: WardenAutoMoveTrigger | 'verdict';
    readonly from: string;
    /** A card drawn where the ferret stands after a move that failed on the new login: the login the limit was on (the others stand there, and the Yes for all is kept under it). */
    readonly limitLogin?: string;
    /** An owner Reject or Clear, read from Asks with its actor. */
    readonly rejected?: true;
  };
  /** The limit reset (an ISO instant) this ferret was already resumed at: one automatic resume per reset. */
  readonly resumed?: string;
  /**
   * A move LANDED on `on` and failed there (its claude ended at the start, its turn could not be typed): the ferret stands on `on`, and the card with the
   * logins is drawn from there. Written down with the hold so that a miss (the facts did not answer, a restart) is tried again at the next look; after
   * three misses the owner is told as before. `others` is how many other ferrets stood at the limit of `subject.agent` when it went wrong.
   */
  readonly landed?: {
    readonly on: string;
    readonly reason: string;
    readonly because: string;
    readonly at: string;
    readonly tries: number;
    readonly others: number;
    readonly oldAskId?: string;
    /** The sentence the first line of the card says, when it is not "<login> did not start" (a pick that was refused: the owner read it where they pressed). */
    readonly words?: string;
    /** The program of the login PROVED ended at its start: only then the login is struck off and the words say it did not start. */
    readonly struck?: true;
    readonly subject: {
      readonly id: string;
      readonly agent: string;
      readonly harness: string;
      readonly model?: string;
      readonly effort?: string;
      readonly mode: 'auto' | 'interactive';
      readonly name?: string;
      readonly trigger: WardenAutoMoveTrigger;
      readonly resetAt?: number;
    };
  };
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
 * (no login to take it, or the owner has not approved the move yet): it resumes on its own login once that is signed in again.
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
  /**
   * The owner's Yes to moving the ferrets off a login that ENDED, by `from|episode` ({@link loginYesKey}): the one question for the login
   * was answered Yes (for the ferret it was asked about, onto `to`), so the others of the same end are moved by the Warden itself, each
   * once, onto `to`. A No is held by the ferret's own rejected proposal. Forgotten after two days. Absent: none.
   */
  readonly loginYes?: Readonly<Record<string, { readonly to: string; readonly at: string }>>;
  /**
   * The owner's No to moving the ferrets off a login that ENDED, by the same key: it holds for every ferret of that end, also when the ferret it was
   * asked about has since stopped or ended (its own memory is dropped then), and also between two logins marked allowed. A new sign-in is a new end,
   * so a new key. Forgotten after two days. Absent: none.
   */
  readonly loginNo?: Readonly<Record<string, { readonly at: string }>>;
  /**
   * The logins a move LANDED on and failed on, by login (its credential id, so two runtimes of one login are one): the Warden moves nobody there by itself, whichever ferret, for an hour
   * or until a move there works. A person may still pick it. Absent: none.
   */
  readonly loginFailed?: Readonly<Record<string, { readonly at: string; readonly reason: string }>>;
}

/** How long a login a move landed on and failed on stays marked. */
const LOGIN_FAILED_MS = HOUR_MS;

/** Whether a move onto `login` landed and failed within the hour before `nowMs`. */
export const loginFailedNow = (memory: AutoMoveMemory, login: string, nowMs: number): boolean => {
  const failed = memory.loginFailed?.[login];
  return failed !== undefined && nowMs - (instantMs(failed.at) ?? 0) < LOGIN_FAILED_MS;
};

export const withLoginFailed = (
  memory: AutoMoveMemory,
  login: string,
  reason: string,
  nowMs: number,
): AutoMoveMemory => ({
  ...memory,
  loginFailed: { ...memory.loginFailed, [login]: { at: new Date(nowMs).toISOString(), reason } },
});

export const withoutLoginFailed = (memory: AutoMoveMemory, login: string): AutoMoveMemory => {
  if (memory.loginFailed?.[login] === undefined) return memory;
  const { [login]: _gone, ...rest } = memory.loginFailed;
  const { loginFailed: _old, ...others } = memory;
  return Object.keys(rest).length === 0 ? others : { ...others, loginFailed: rest };
};

/** The key of {@link AutoMoveMemory.loginYes}: the login the ferret stands on and the end it is in (its episode without a stay suffix). */
export const loginYesKey = (from: string, episode: string): string =>
  `${from}|${episode.replace(/(-s\d+)?(-hour)?(-w\d+)?$/, '')}`;

export const withLoginNo = (memory: AutoMoveMemory, key: string, nowMs: number): AutoMoveMemory =>
  memory.loginNo?.[key] !== undefined
    ? memory
    : { ...memory, loginNo: { ...memory.loginNo, [key]: { at: new Date(nowMs).toISOString() } } };

export const withLoginYes = (memory: AutoMoveMemory, key: string, to: string, nowMs: number): AutoMoveMemory => ({
  ...memory,
  loginYes: { ...memory.loginYes, [key]: { to, at: new Date(nowMs).toISOString() } },
});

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

/** Jobs just stopped for a move: the ferret is owed the words that name them. The newest are kept when there are too many. */
export function withStoppedJobs(
  memory: AutoMoveMemory,
  sessionId: string,
  jobs: readonly StoppedJob[],
): AutoMoveMemory {
  if (jobs.length === 0) return memory;
  return withSession(memory, sessionId, entry => ({
    ...entry,
    stoppedJobs: [
      ...(entry.stoppedJobs ?? []),
      ...jobs.map(job => ({ ...job, command: job.command.slice(0, STOPPED_COMMAND_KEPT) })),
    ].slice(-STOPPED_JOBS_KEPT),
  }));
}

export const owedJobs = (memory: AutoMoveMemory, sessionId: string): readonly StoppedJob[] =>
  memoryOf(memory, sessionId).stoppedJobs ?? [];

/** The ferret was told. */
export function withoutStoppedJobs(memory: AutoMoveMemory, sessionId: string): AutoMoveMemory {
  if (memoryOf(memory, sessionId).stoppedJobs === undefined) return memory;
  return withSession(memory, sessionId, ({ stoppedJobs: _told, ...entry }) => entry);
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

/** How long after a move a limit of the ferret is not yet believed. */
const MOVED_JUST_NOW_MS = 5 * 60_000;

/**
 * Whether the ferret was moved so lately that a limit read of it can still be the OLD login's: its conversation goes along and ends on that
 * limit until its first turn on the new login begins (seconds, minutes on a busy computer). Believed, it would send the ferret on to a third
 * login, and count the login it has just reached as spent. A real limit of the new login is acted on when this is over.
 */
export function movedJustNow(memory: AutoMoveMemory, sessionId: string, nowMs: number): boolean {
  return memoryOf(memory, sessionId).moves.some(at => Math.abs(nowMs - (instantMs(at) ?? 0)) < MOVED_JUST_NOW_MS);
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
      session.stay === undefined &&
      session.asked === undefined &&
      session.stoppedJobs === undefined &&
      session.held === undefined &&
      session.failedMoves === undefined &&
      session.proposed === undefined &&
      session.landed === undefined &&
      session.resumed === undefined &&
      session.waiting === undefined &&
      (session.retry === undefined || nowMs >= session.retry.after)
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
  const loginYes = Object.fromEntries(
    Object.entries(memory.loginYes ?? {}).filter(([, yes]) => nowMs - (instantMs(yes.at) ?? 0) < 48 * HOUR_MS),
  );
  const loginNo = Object.fromEntries(
    Object.entries(memory.loginNo ?? {}).filter(([, no]) => nowMs - (instantMs(no.at) ?? 0) < 48 * HOUR_MS),
  );
  const loginFailed = Object.fromEntries(
    Object.entries(memory.loginFailed ?? {}).filter(
      ([, failed]) => nowMs - (instantMs(failed.at) ?? 0) < LOGIN_FAILED_MS,
    ),
  );
  return {
    sessions,
    ...(Object.keys(loginFailed).length === 0 ? {} : { loginFailed }),
    ...(Object.keys(ends).length === 0 ? {} : { ends }),
    ...(Object.keys(loginYes).length === 0 ? {} : { loginYes }),
    ...(Object.keys(loginNo).length === 0 ? {} : { loginNo }),
  };
}

/** Why a ferret was held, as a key: the same trigger, login and reason is one episode, told once. */
export function autoMoveHoldKey(subject: Pick<AutoMoveSubject, 'trigger' | 'agent'>, reason: string): string {
  return `${subject.trigger}|${subject.agent}|${reason}`;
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
  loginYes: z.record(z.string(), z.object({ to: z.string().min(1), at: Instant })).optional(),
  loginNo: z.record(z.string(), z.object({ at: Instant })).optional(),
  loginFailed: z.record(z.string(), z.object({ at: Instant, reason: z.string() })).optional(),
  sessions: z.record(
    z.string(),
    z.object({
      moves: z.array(Instant).default([]),
      stay: z.object({ from: z.string().min(1), since: Instant }).optional(),
      vetoTold: z.string().min(1).optional(),
      landed: z
        .object({
          on: z.string().min(1),
          reason: z.string(),
          because: z.string(),
          at: Instant,
          tries: z.number().int().nonnegative(),
          others: z.number().int().nonnegative(),
          oldAskId: z.string().min(1).optional(),
          words: z.string().min(1).optional(),
          struck: z.literal(true).optional(),
          subject: z.object({
            id: z.string().min(1),
            agent: z.string().min(1),
            harness: z.string().min(1),
            model: z.string().optional(),
            effort: z.string().optional(),
            mode: z.enum(['auto', 'interactive']),
            name: z.string().optional(),
            trigger: WardenAutoMoveTriggerSchema,
            resetAt: z.number().optional(),
          }),
        })
        .optional(),
      asked: z
        .object({
          at: Instant,
          trigger: WardenAutoMoveTriggerSchema,
          from: z.string().min(1),
          reset: z.number().optional(),
          away: z.number().optional(),
        })
        .optional(),
      stoppedJobs: StoppedJobsSchema.optional(),
      held: z.string().min(1).optional(),
      retry: MoveRetrySchema.optional(),
      failedMoves: FailedMovesSchema.optional(),
      launchReadHold: LaunchReadHoldSchema.optional(),
      atWork: AtWorkSchema.optional(),
      proposed: z
        .object({
          at: Instant,
          trigger: z.union([WardenAutoMoveTriggerSchema, z.literal('verdict')]),
          from: z.string().min(1),
          limitLogin: z.string().min(1).optional(),
          rejected: z.literal(true).optional(),
          askId: z.string().min(1).optional(),
          raiseKey: z.string().min(1).optional(),
          because: z.string().min(1).optional(),
          reading: z.string().min(1).optional(),
          rejectedAt: Instant.optional(),
          workedSince: Instant.optional(),
          fullUntil: Instant.optional(),
          atLimit: z.literal(true).optional(),
        })
        .optional(),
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

/** What is left of a login, in percent, or none when it is not known. */
export const leftPercentOf = (runtime: FleetRuntimeView, facts: PackFleetFacts): number | undefined =>
  quotaOfRuntime(runtime, facts).leftPercent;

/** A number read less than this long ago says how much is left on a card, with its age (an older one is "no fresh number"). */
const CARD_NUMBER_MS = 10 * 60_000;

/** What is left of a login, in the words a card says it: "37% left", or "no fresh number, last read 25 h ago" for an old reading. */
export function roomWords(runtime: FleetRuntimeView, facts: PackFleetFacts): string {
  const quota = quotaOfRuntime(runtime, facts);
  if (quota.state === 'unknown') {
    const read = /last read ([^)]+)/u.exec(quota.summary)?.[1];
    // A number read a few minutes ago is no "no fresh number" on a card: what it says stands, with its age. Only an old one is no number.
    const recent = quotaOf(
      facts.credentials.find(credential => credential.id === runtime.credential.id),
      facts.now,
      facts.paneLimits?.get(runtime.credential.id),
      CARD_NUMBER_MS,
    );
    if (read !== undefined && recent.state !== 'unknown' && recent.leftPercent !== undefined)
      return `${String(recent.leftPercent)}% left (read ${read})`;
    return read === undefined ? 'no number yet' : `no fresh number, last read ${read}`;
  }
  return quota.leftPercent === undefined ? quota.summary : `${String(quota.leftPercent)}% left`;
}

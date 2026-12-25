/**
 * The TRIAGE tier: what happens to a flag between the free sweep and the expensive investigation, and
 * the daily budget that bounds it.
 *
 * ═══ JEV IS THE FIRST RESPONDER ═══
 *
 * Jev walks a decision tree of yes/no questions about a flag (`jev-tree.ts`): the daemon answers the facts,
 * Jev the judgements, and the leaf it reaches is `leave` or one of the acts that fit the flag
 * ({@link JEV_ACTS_BY_KIND}: nudge, resume, restart, failover, stop). The tree holds every answer on its path
 * to the leaf's bar and names the first one below it; the leaf it reaches is believed only as far as
 * {@link firstResponse} allows:
 *
 * - `leave` at or above `guard.threshold` clears the flag, exactly as an investigation's LEAVE does;
 * - an act is CARRIED OUT only when Jev is at least as sure as the owner's bar for that act
 *   (`jevActs`, riskier acts higher, `1` meaning never) AND the owner lets the Warden do it alone
 *   (`mayActAlone`). It goes through the same remedies, the same permissions and the same records as
 *   an investigation's verdict (`remedy.ts`). A nudge also needs a message Jev chose just as surely;
 * - EVERYTHING ELSE ESCALATES: unsure, not sure enough, an act the owner keeps for themselves, a
 *   failover (Jev cannot name the login to move to), and every failure — no key, a timeout, a refusal,
 *   an unreadable answer, the cap, a provider back-off. Escalating means an investigation while that
 *   layer is on and under its cap, and otherwise the owner's Needs you; a confident
 *   recommendation the Warden could not carry out is put in front of the owner as held. An
 *   investigation that fails leaves the flag standing, which is the owner's Needs you too.
 *
 * So a broken, unsure or unreachable Jev costs money or the owner's attention and never acts on noise or
 * hides a stuck ferret — the doctrine's direction: on missing evidence, refuse to bless or act.
 *
 * ═══ ONE TRY ═══
 *
 * Jev acts on a SUBJECT (`backoff.ts`: this turn's episode, or this stuck command) at most once. The
 * act is given its backoff rung to land, and meanwhile nothing else on that ferret is acted on or
 * looked at. If the same kind of trouble is still — or again, within a day — flagged on that ferret
 * after that, Jev is not asked again: the flag escalates. An act changes the subject by its own effect
 * (a nudge starts a new turn), so a new subject alone is not a new situation.
 *
 * ═══ NO UNATTENDED SPEND BY SURPRISE ═══
 *
 * The rules are always on and spend nothing; Jev and investigations are each an opt-in LAYER with a
 * daily cap counted per UTC day. A cap that is reached turns off its own layer until midnight, and the
 * status says so. An investigation is priced from its own transcript after it finishes, so while one is
 * still unpriced its cost is estimated at the DEAREST one ever priced, and at least {@link UNPRICED_FLOOR_USD}
 * — an estimate used only to GATE, never shown as spend (the savings line keeps the honest average). The real
 * price replaces the estimate the moment it lands.
 *
 * ═══ JEV IS ASKED ONCE PER FLAG ═══
 *
 * A flag Jev passed on is remembered for as long as it persists in the same status
 * ({@link passedOnKey}), so a flag that waits for the owner — or for a free slot — is not paid for
 * again every sweep.
 *
 * Pure: no IO, no clock, no globals.
 */

import type {
  WardenCap,
  WardenCaps,
  WardenGuardFailureCode,
  WardenInvestigationOrigin,
  WardenJevAct,
  WardenJevActs,
  WardenJevBefore,
  WardenLayerStatus,
  WardenLayers,
  WardenMayActAlone,
  WardenSavings,
  WardenSpend,
  WardenTriageReason,
} from './protocol.ts';
import type { TriageActVerdict, TriageDecision, TriageSnapshot } from './jev.ts';
import { type WardenAnomaly, type WardenAnomalyKind, wardenAnomalySubject } from './detect.ts';
import { instantMs } from './time.ts';
import type { WardenVerdictKind } from './verdicts.ts';

const HOUR_MS = 3_600_000;

/**
 * The share of a layer's daily cap it may spend in any one UTC hour. On 2026-10-29 the investigation
 * cap was gone by 01:23 and Jev's by 11:00, each in a burst — after which every flag waited for the
 * owner for the rest of the day. A quarter means a day lasts at least four busy hours.
 */
export const HOURLY_CAP_SHARE = 0.25;

/** The UTC calendar day an instant falls on, `YYYY-MM-DD`: the day every cap counts against. */
export function utcDay(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

/** The UTC clock hour an instant falls in, `YYYY-MM-DDTHH`: the hour the pacing counts against. */
function utcHour(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 13);
}

/** The top of the next UTC hour. */
function nextUtcHourMs(nowMs: number): number {
  return Math.floor(nowMs / HOUR_MS) * HOUR_MS + HOUR_MS;
}

/** Today's Jev counters. Investigations are counted from their own records, so they cannot drift. */
export interface WardenTriageDay {
  readonly day: string;
  /** Flags that appeared this day: a (session, kind) pair absent from the sweep before. */
  readonly flags: number;
  readonly jevDecisions: number;
  readonly jevSkips: number;
  /** Flags Jev settled by acting alone. Absent in a day recorded before Jev could act. */
  readonly jevActions?: number;
  readonly jevUsd: number;
  /** The UTC hour `jevHourUsd` counts (`YYYY-MM-DDTHH`). Absent in a day recorded before pacing. */
  readonly jevHour?: string;
  /** Jev's spend in `jevHour`. */
  readonly jevHourUsd?: number;
}

/** One investigation the Warden started, kept so its cost can be priced once analytics has read it. */
export interface WardenInvestigationRecord {
  /** The warden's own session id. */
  readonly id: string;
  readonly scope: 'session' | 'fleet';
  readonly origin: WardenInvestigationOrigin;
  readonly targetId?: string;
  readonly anomalyKind?: WardenAnomalyKind;
  readonly startedAt: string;
  readonly finishedAt?: string;
  readonly reportPath: string;
  readonly verdict?: WardenVerdictKind;
  readonly costUsd?: number;
  readonly agent?: string;
  readonly model?: string;
  /** The investigator's own name, `warden-00002a` (stored lowercase). */
  readonly wardenName?: string;
  /** What Jev did about the flag first (`jev-checks.ts` {@link jevBeforeInvestigation}). Session investigations only. */
  readonly jev?: WardenJevBefore;
}

/** Every priced investigation ever, as a running total, so the savings line can say what one costs. */
export interface WardenCostAverage {
  readonly count: number;
  readonly totalUsd: number;
  /** The dearest priced investigation ever (an unpriced one is gated at it). Absent before the first one is priced after this field came. */
  readonly maxUsd?: number;
}

/** The guard's own health: the last failure, and a back-off a rate limit or an overload asked for. */
export interface WardenGuardHealth {
  readonly lastFailure?: { readonly code: WardenGuardFailureCode; readonly at: string };
  readonly backoffUntil?: string;
}

const EMPTY_TRIAGE_DAY = (day: string): WardenTriageDay => ({
  day,
  flags: 0,
  jevDecisions: 0,
  jevSkips: 0,
  jevUsd: 0,
});

/** Today's counters, started afresh when the stored ones belong to an earlier day. */
export function triageDayFor(stored: WardenTriageDay | undefined, nowMs: number): WardenTriageDay {
  const day = utcDay(nowMs);
  return stored?.day === day ? stored : EMPTY_TRIAGE_DAY(day);
}

/**
 * What an investigation WITHOUT a price counts as, at the least: a look whose cost never got a price must never count as nothing, and
 * a first one with nothing to compare with is gated at a dollar.
 */
export const UNPRICED_FLOOR_USD = 1;

/**
 * What one investigation with no price is gated at: the dearest look ever priced (the stored maximum, or a priced record still in the
 * list when the maximum was not stored yet), and never less than {@link UNPRICED_FLOOR_USD}. Used only to GATE; never shown as spend.
 */
export function unpricedInvestigationUsd(
  average: WardenCostAverage | undefined,
  records: readonly WardenInvestigationRecord[],
): number {
  const dearestOfRecords = records.reduce((most, record) => Math.max(most, record.costUsd ?? 0), 0);
  return Math.max(UNPRICED_FLOOR_USD, average?.maxUsd ?? 0, dearestOfRecords);
}

/** The average priced investigation, or `undefined` when none has ever been priced. */
export function averageInvestigationUsd(average: WardenCostAverage | undefined): number | undefined {
  return average === undefined || average.count === 0 ? undefined : average.totalUsd / average.count;
}

/** Investigations that STARTED on the given UTC day. */
function startedOn(records: readonly WardenInvestigationRecord[], day: string): readonly WardenInvestigationRecord[] {
  return records.filter(record => {
    const at = instantMs(record.startedAt);
    return at !== undefined && utcDay(at) === day;
  });
}

/** Jev's spend in the UTC hour `nowMs` falls in. */
export function jevUsdThisHour(today: WardenTriageDay, nowMs: number): number {
  return today.jevHour === utcHour(nowMs) ? (today.jevHourUsd ?? 0) : 0;
}

/**
 * What an ask to Jev is expected to cost BEFORE it is sent: the length of what will be sent (characters / 3, rounded up, the same
 * count a reply without a number is charged by) at the guard's price. Every Jev ask is checked with this, in {@link jevAskFits}.
 */
export function estimateAskUsd(chars: number, usdPerMillionInputTokens: number): number {
  return (Math.ceil(chars / 3) / 1_000_000) * usdPerMillionInputTokens;
}

/**
 * THE ONE PLACE that says whether an ask fits the stop: what is spent today, in this hour, and on its way, PLUS this ask's own
 * estimate, must stay within the day's dollars, and within the hour's share of them. An ask is never let through because the
 * day was still under the stop BEFORE it: the worst day is the stop itself. With an estimate of nothing it is the old rule
 * (strictly under both).
 */
export function jevAskFits(
  spent: { readonly dayUsd: number; readonly hourUsd: number },
  capUsd: number,
  estimateUsd: number,
): boolean {
  const hourCap = capUsd * HOURLY_CAP_SHARE;
  return (
    spent.dayUsd < capUsd &&
    spent.hourUsd < hourCap &&
    spent.dayUsd + estimateUsd <= capUsd &&
    spent.hourUsd + estimateUsd <= hourCap
  );
}

/** Whether an ask could not be sent even on an empty day: it is bigger than the hour's share of the stop (the smaller bound). */
export function jevAskNeverFits(capUsd: number, estimateUsd: number): boolean {
  return estimateUsd > capUsd * HOURLY_CAP_SHARE;
}

/** Whether Jev may be called now: under its daily cap, and under its share of it for this hour; with `estimateUsd`, this ask's own cost fits as well. */
export function jevWithinBudget(today: WardenTriageDay, caps: WardenCaps, nowMs: number, estimateUsd = 0): boolean {
  return jevAskFits({ dayUsd: today.jevUsd, hourUsd: jevUsdThisHour(today, nowMs) }, caps.jevUsdPerDay, estimateUsd);
}

/** Investigations started within the hour before `nowMs`. */
export function investigationsInLastHour(records: readonly WardenInvestigationRecord[], nowMs: number): number {
  return records.filter(record => {
    const at = instantMs(record.startedAt);
    return at !== undefined && at > nowMs - HOUR_MS && at <= nowMs;
  }).length;
}

export interface WardenSpendInput {
  readonly caps: WardenCaps;
  readonly today: WardenTriageDay;
  readonly records: readonly WardenInvestigationRecord[];
  readonly average?: WardenCostAverage;
  readonly nowMs: number;
}

/**
 * Today's spend against both caps. Either, both or neither may be hit: each is its own layer's.
 *
 * An unpriced investigation is gated at the DEAREST priced one, and at least a dollar: it has happened and it will cost
 * something, and gating it at zero (or at an average) would let a run of unpriced investigations walk straight past the
 * cap. It holds back the NEXT looks only: a look that already runs is never stopped by it.
 */
export function wardenSpend(input: WardenSpendInput): WardenSpend {
  const today = startedOn(input.records, input.today.day);
  const investigationUsd = today.reduce((sum, record) => sum + (record.costUsd ?? 0), 0);
  const pending = today.filter(record => record.costUsd === undefined).length;
  const average = unpricedInvestigationUsd(input.average, input.records);
  const estimate = investigationUsd + pending * average;
  const hour = utcHour(input.nowMs);
  const hourEstimate = today
    .filter(record => {
      const at = instantMs(record.startedAt);
      return at !== undefined && utcHour(at) === hour;
    })
    .reduce((sum, record) => sum + (record.costUsd ?? average), 0);
  const daily: WardenCap[] = [
    ...(input.today.jevUsd >= input.caps.jevUsdPerDay ? (['jev'] as const) : []),
    ...(estimate >= input.caps.investigationUsdPerDay ? (['investigation'] as const) : []),
  ];
  const paced: WardenCap[] = [
    ...(!daily.includes('jev') && !jevWithinBudget(input.today, input.caps, input.nowMs) ? (['jev'] as const) : []),
    ...(!daily.includes('investigation') && hourEstimate >= input.caps.investigationUsdPerDay * HOURLY_CAP_SHARE
      ? (['investigation'] as const)
      : []),
  ];
  const capsHit = (['jev', 'investigation'] as const).filter(cap => daily.includes(cap) || paced.includes(cap));
  return {
    day: input.today.day,
    jevUsd: input.today.jevUsd,
    jevCapUsd: input.caps.jevUsdPerDay,
    investigationUsd,
    investigationCapUsd: input.caps.investigationUsdPerDay,
    pendingInvestigations: pending,
    capsHit,
    ...(paced.length === 0 ? {} : { capsPaced: paced, pacedUntil: new Date(nextUtcHourMs(input.nowMs)).toISOString() }),
    investigationsLastHour: investigationsInLastHour(input.records, input.nowMs),
    maxInvestigationsPerHour: input.caps.maxInvestigationsPerHour,
  };
}

/** Each layer in effect right now, with the reason it is off when the owner switched it on. */
export interface WardenLayersInEffect {
  readonly jev: WardenLayerStatus;
  readonly llm: WardenLayerStatus;
}

/** A layer as configured, switched off for `off` when that is set. */
function layerStatus(configured: boolean, off: WardenTriageReason | undefined): WardenLayerStatus {
  if (!configured) return { configured, active: false, reason: 'configured' };
  return off === undefined
    ? { configured, active: true, reason: 'configured' }
    : { configured, active: false, reason: off };
}

/**
 * The layers actually in effect.
 *
 * EACH CAP TURNS OFF ONLY ITS OWN LAYER. The Jev cap stops Jev and leaves investigations to look at
 * every flag; the investigation cap stops investigations and leaves Jev clearing what it can, so the
 * owner is shown only the flags Jev did not. The rules underneath cost nothing and never stop. With no
 * usable investigation login an investigation has nothing to run on, so that layer is off as
 * `no_login` rather than spent on a name this machine does not have. Jev needs no login.
 */
export function effectiveLayers(
  layers: WardenLayers,
  enabled: boolean,
  spend: Pick<WardenSpend, 'capsHit'>,
  hasLogin = true,
): WardenLayersInEffect {
  const jevOff = !enabled ? 'disabled' : spend.capsHit.includes('jev') ? 'jev_cap' : undefined;
  const llmOff = !enabled
    ? 'disabled'
    : !hasLogin
      ? 'no_login'
      : spend.capsHit.includes('investigation')
        ? 'investigation_cap'
        : undefined;
  return { jev: layerStatus(layers.jev, jevOff), llm: layerStatus(layers.llm, llmOff) };
}

/**
 * The acts that fit each kind of flag: what Jev is offered beside `leave` and `unsure`. A kind with
 * none — a question waiting on the owner, wreckage of a ferret that has finished, a fault of the daemon
 * or of a provider rather than of one ferret — is never acted on by Jev, only left or handed on.
 */
export const JEV_ACTS_BY_KIND: Readonly<Record<WardenAnomalyKind, readonly TriageActVerdict[]>> = {
  sus_thinking: ['nudge', 'restart', 'failover', 'stop'],
  sus_subprocess: ['nudge', 'restart', 'stop'],
  agent_frozen: ['nudge', 'restart', 'failover', 'stop'],
  quota_reset_passed: ['resume'],
  declared_wait_overdue: ['nudge'],
  peer_wait_unanswerable: ['nudge', 'stop'],
  unattended_question: [],
  abandoned_wreckage: [],
  dead_monitor: [],
  provider_unavailable: ['failover'],
  owner_request: [],
  orphaned_card: [],
  report_overdue: [],
  input_stuck: [],
  inbox_stuck: [],
};

/** The acts Jev is offered for one flag. A flag about several ferrets is no one ferret's to act on. */
export function jevActsFor(
  anomaly: Pick<WardenAnomaly, 'kind' | 'fleetKey' | 'affectedSessionIds'>,
): readonly TriageActVerdict[] {
  if (anomaly.fleetKey !== undefined || anomaly.affectedSessionIds !== undefined) return [];
  return JEV_ACTS_BY_KIND[anomaly.kind];
}

/**
 * The kinds Jev is never asked about: what they say is a fact about the DAEMON, not about anything a
 * ferret's transcript or screen can show. `dead_monitor` means "this daemon is not watching the turn" —
 * Jev, shown the turn, can neither confirm nor refute it, and is offered no act on it. On 2026-10-29 it
 * answered `unsure` to every one of 39 such flags, which was right, and paid for each.
 */
const JEV_BLIND_KINDS: ReadonlySet<WardenAnomalyKind> = new Set(['dead_monitor', 'owner_request', 'inbox_stuck']);

/** Whether Jev is worth asking about this flag at all: a flag it cannot judge is handed on unasked. */
export function jevJudges(anomaly: Pick<WardenAnomaly, 'kind'>): boolean {
  return !JEV_BLIND_KINDS.has(anomaly.kind);
}

/** Why Jev's answer was handed on instead of carried out. */
type JevEscalation =
  /** Jev chose `unsure`. */
  | 'unsure'
  /** Jev was less sure than the bar for what it chose. */
  | 'not_sure_enough'
  /** The owner's bar for this act is 1: Jev never does it alone. */
  | 'never_alone'
  /** The owner has not let the Warden do this act alone. */
  | 'not_allowed'
  /** A nudge without a message Jev chose as surely. */
  | 'no_message'
  /** A failover: Jev cannot name the login to move to. */
  | 'cannot_choose_login'
  /** An act that was not offered for this flag — never carried out, whoever answered. */
  | 'not_offered'
  /** No real answer came back — or none was asked for (cap, back-off, unredactable snapshot). */
  | 'failed'
  /** Jev already acted on this subject, and it is still flagged. */
  | 'already_acted';

/** What Jev's answer means for one flag, after the owner's bars and permissions. */
export type WardenGuardOutcome =
  | { readonly kind: 'leave'; readonly confidence: number; readonly reason?: string }
  | {
      readonly kind: 'act';
      readonly act: WardenJevAct;
      readonly confidence: number;
      readonly reason: string;
      /** The nudge's message. */
      readonly message?: string;
    }
  | {
      readonly kind: 'escalate';
      readonly why: JevEscalation;
      readonly confidence: number;
      /** An act Jev was sure of and the Warden could not carry out alone: shown to the owner as held. */
      readonly recommends?: TriageActVerdict;
      readonly reason?: string;
      readonly failure?: WardenGuardFailureCode;
    };

/** The owner's settings {@link firstResponse} applies. */
export interface JevResponderPolicy {
  /** `guard.threshold`: how sure Jev must be to leave a flag. */
  readonly leaveThreshold: number;
  readonly acts: WardenJevActs;
  readonly mayActAlone: WardenMayActAlone;
  /** The acts this flag offered ({@link jevActsFor}). An answer outside them is never carried out. */
  readonly offered: readonly TriageActVerdict[];
}

const isJevAct = (verdict: TriageActVerdict): verdict is WardenJevAct => verdict !== 'failover';

/**
 * What one answer of Jev's means — the decision table of the first responder. Total and pure.
 *
 * An act's own bar comes first, then the owner's permission, then (for a nudge) its message. An act
 * whose bar is `1`, or that is not allowed alone, or a failover, is still worth showing the owner when
 * Jev was sure of it — at its bar, or at the leave bar for one Jev never does alone — so it carries
 * `recommends`. Anything Jev was not sure of carries nothing: it is no recommendation.
 */
export function firstResponse(decision: TriageDecision, policy: JevResponderPolicy): WardenGuardOutcome {
  const { confidence, verdict } = decision;
  const reason = decision.reason === undefined ? {} : { reason: decision.reason };
  if (decision.failure !== undefined)
    return { kind: 'escalate', why: 'failed', confidence: 0, failure: decision.failure.code };
  if (verdict === 'unsure') return { kind: 'escalate', why: 'unsure', confidence, ...reason };
  if (verdict === 'leave')
    return confidence >= policy.leaveThreshold
      ? { kind: 'leave', confidence, ...reason }
      : { kind: 'escalate', why: 'not_sure_enough', confidence, ...reason };
  // Defence in depth: the guard is told what it may choose, and this is checked again here.
  if (!policy.offered.includes(verdict)) return { kind: 'escalate', why: 'not_offered', confidence, ...reason };
  const bar = isJevAct(verdict) ? policy.acts[verdict] : 1;
  const never = bar >= 1;
  if (confidence < (never ? policy.leaveThreshold : bar))
    return { kind: 'escalate', why: 'not_sure_enough', confidence, ...reason };
  const recommend = { kind: 'escalate', confidence, recommends: verdict, ...reason } as const;
  if (!isJevAct(verdict)) return { ...recommend, why: 'cannot_choose_login' };
  if (never) return { ...recommend, why: 'never_alone' };
  if (!policy.mayActAlone[verdict]) return { ...recommend, why: 'not_allowed' };
  if (verdict === 'nudge' && (decision.nudge === undefined || decision.nudge.confidence < bar))
    return { kind: 'escalate', why: 'no_message', confidence, ...reason };
  return {
    kind: 'act',
    act: verdict,
    confidence,
    reason: decision.reason ?? verdict,
    ...(verdict === 'nudge' && decision.nudge !== undefined ? { message: decision.nudge.message } : {}),
  };
}

/** The failures that ask the guard to wait before it is called again. */
const BACKOFF_CODES: ReadonlySet<WardenGuardFailureCode> = new Set(['rate_limited', 'overloaded']);

/** How long to leave the guard alone when the provider did not say. */
export const DEFAULT_GUARD_BACKOFF_MS = 60_000;

/**
 * The guard's health after one decision. A real answer clears the last failure; a rate limit or an
 * overload starts a back-off — the provider's own `retry-after` when it sent one — during which flags
 * go straight to investigation rather than hammering it.
 */
export function guardHealthAfter(
  health: WardenGuardHealth,
  decision: TriageDecision,
  nowMs: number,
): WardenGuardHealth {
  const failure = decision.failure;
  if (failure === undefined) return {};
  const at = new Date(nowMs).toISOString();
  const backoffMs = BACKOFF_CODES.has(failure.code) ? (failure.retryAfterMs ?? DEFAULT_GUARD_BACKOFF_MS) : undefined;
  return {
    ...health,
    lastFailure: { code: failure.code, at },
    ...(backoffMs === undefined ? {} : { backoffUntil: new Date(nowMs + backoffMs).toISOString() }),
  };
}

/** True while a back-off the provider asked for is still running. */
export function guardBackingOff(health: WardenGuardHealth, nowMs: number): boolean {
  const until = instantMs(health.backoffUntil);
  return until !== undefined && until > nowMs;
}

/**
 * Count one decision into today's counters and this hour's spend. A failure is no decision — nothing
 * came back to decide with — but what the provider charged for it, if anything, is still spent.
 */
export function recordGuardDecision(
  today: WardenTriageDay,
  decision: TriageDecision,
  outcome: WardenGuardOutcome,
  nowMs: number,
): WardenTriageDay {
  const cost = decision.costUsd ?? 0;
  return {
    ...today,
    jevDecisions: today.jevDecisions + (decision.failure === undefined ? 1 : 0),
    jevSkips: today.jevSkips + (outcome.kind === 'leave' ? 1 : 0),
    jevUsd: today.jevUsd + cost,
    jevHour: utcHour(nowMs),
    jevHourUsd: jevUsdThisHour(today, nowMs) + cost,
  };
}

/**
 * Count what ONE call to Jev cost into today's dollars and this hour's, and nothing else: it is no decision of the Warden's sweep and
 * no health signal of its guard (the decision API may ask another endpoint). The one stop of the day's amount counts every ask.
 */
export function recordJevSpend(today: WardenTriageDay, costUsd: number, nowMs: number): WardenTriageDay {
  return {
    ...today,
    jevUsd: today.jevUsd + costUsd,
    jevHour: utcHour(nowMs),
    jevHourUsd: jevUsdThisHour(today, nowMs) + costUsd,
  };
}

/** The decision as the day counts it when the one stop books the cost (`spend-stop.ts`): everything but the dollars, which are booked once, there. */
export function withoutCost(decision: TriageDecision): TriageDecision {
  const { costUsd, ...rest } = decision;
  return costUsd === undefined ? decision : rest;
}

/** Count one act Jev carried out alone into today's counters. */
export function recordJevAction(today: WardenTriageDay): WardenTriageDay {
  return { ...today, jevActions: (today.jevActions ?? 0) + 1 };
}

/**
 * Take back an act that did not settle its flag — the same subject was handed on after it — so the
 * savings line never counts one flag as both an investigation not bought and one bought. Only an act
 * counted on the same day can be taken back from it.
 */
export function retractJevAction(today: WardenTriageDay, actedAtMs: number | undefined): WardenTriageDay {
  if (actedAtMs === undefined || utcDay(actedAtMs) !== today.day || (today.jevActions ?? 0) === 0) return today;
  return { ...today, jevActions: (today.jevActions ?? 0) - 1 };
}

/**
 * Flags that are new this sweep: a (session, kind) pair the previous sweep did not see. A flag that
 * persists across sweeps is counted once, which is what "N flags today" means to a person.
 */
export function newFlagCount(previous: readonly WardenAnomaly[], current: readonly WardenAnomaly[]): number {
  const seen = new Set(previous.map(anomaly => `${anomaly.kind}\u0000${anomaly.sessionId}`));
  return current.filter(anomaly => !seen.has(`${anomaly.kind}\u0000${anomaly.sessionId}`)).length;
}

/**
 * Today's savings line. `savedUsd` exists only when an investigation has ever been priced: every flag
 * Jev left or acted on alone is an investigation not bought.
 */
export function wardenSavings(
  today: WardenTriageDay,
  records: readonly WardenInvestigationRecord[],
  average: WardenCostAverage | undefined,
): WardenSavings {
  const avg = averageInvestigationUsd(average);
  return {
    day: today.day,
    flags: today.flags,
    jevDecisions: today.jevDecisions,
    jevSkips: today.jevSkips,
    ...(today.jevActions === undefined ? {} : { jevActions: today.jevActions }),
    investigations: startedOn(records, today.day).length,
    ...(avg === undefined
      ? {}
      : {
          averageInvestigationUsd: avg,
          savedUsd: Math.max(0, (today.jevSkips + (today.jevActions ?? 0)) * avg - today.jevUsd),
        }),
  };
}

// ── The snapshot Jev is shown ────────────────────────────────────────────────────────────────────

/** What the daemon can read about a flagged ferret: its recent turns and its screen tail. */
export interface WardenTriageEvidence {
  readonly recentTurns: readonly string[];
  readonly paneTail?: string;
}

/**
 * The flag as Jev sees it, BEFORE redaction: the kind, the sweep's own sentence, a few scalar facts and
 * the evidence. Deliberately narrow — no paths, no ids beyond what the sentence already names.
 */
export function triageSnapshotOf(anomaly: WardenAnomaly, evidence: WardenTriageEvidence): TriageSnapshot {
  const facts: Record<string, string | number | boolean> = {
    subject: wardenAnomalySubject(anomaly.kind),
    status: anomaly.status,
    ...(anomaly.idleMinutes === undefined ? {} : { idleMinutes: anomaly.idleMinutes }),
    ...(anomaly.since === undefined ? {} : { since: anomaly.since }),
    ...(anomaly.affectedSessionIds === undefined ? {} : { affectedSessions: anomaly.affectedSessionIds.length }),
    ...(anomaly.provider === undefined ? {} : { provider: anomaly.provider }),
  };
  const acts = jevActsFor(anomaly);
  return {
    anomaly: anomaly.kind,
    summary: anomaly.detail,
    facts,
    recentTurns: evidence.recentTurns,
    ...(evidence.paneTail === undefined ? {} : { paneTail: evidence.paneTail }),
    ...(acts.length === 0 ? {} : { acts }),
  };
}

/** The vault redactor, as narrow as the snapshot needs. It THROWS when the vault cannot be opened. */
export interface WardenTextRedactor {
  /**
   * Every string of one snapshot under ONE vault open; `scrub` is valid only while `work` runs. `text` is the sliced async mask:
   * a summary can be large (it carries a ferret's own reason, uncapped), and the event loop gets a turn while it is read.
   */
  batch<T>(work: (scrub: { text(text: string): Promise<string> }) => Promise<T>): Promise<T>;
}

/**
 * Every string in the snapshot through the vault redactor, so a secret that reached a transcript or a
 * screen is masked before anything leaves the machine. A redactor that fails propagates its error:
 * text that cannot be scrubbed is text that must not be sent.
 */
export async function redactTriageSnapshot(
  snapshot: TriageSnapshot,
  redactor: WardenTextRedactor,
): Promise<TriageSnapshot> {
  return await redactor.batch(async scrub => {
    const facts: Record<string, string | number | boolean> = {};
    for (const [key, value] of Object.entries(snapshot.facts))
      facts[key] = typeof value === 'string' ? await scrub.text(value) : value;
    const summary = await scrub.text(snapshot.summary);
    const recentTurns: string[] = [];
    for (const turn of snapshot.recentTurns) recentTurns.push(await scrub.text(turn));
    const paneTail = snapshot.paneTail === undefined ? undefined : await scrub.text(snapshot.paneTail);
    return {
      anomaly: snapshot.anomaly,
      summary,
      facts,
      recentTurns,
      ...(paneTail === undefined ? {} : { paneTail }),
      ...(snapshot.acts === undefined ? {} : { acts: snapshot.acts }),
    };
  });
}

// ── Flags Jev passed on ──────────────────────────────────────────────────────────────────────────

/** Identity of one flag Jev passed on: its kind, its ferret, and the status the ferret was in. */
export function passedOnKey(anomaly: Pick<WardenAnomaly, 'kind' | 'sessionId' | 'status'>): string {
  return `${anomaly.kind}\u0000${anomaly.sessionId}\u0000${anomaly.status}`;
}

/**
 * The flags Jev passed on that still stand. A flag that is gone, or whose ferret changed status, is a
 * new situation: if it comes back, Jev is asked again.
 */
export function prunePassedOn(passedOn: readonly string[], current: readonly WardenAnomaly[]): readonly string[] {
  const standing = new Set(current.map(passedOnKey));
  return passedOn.filter(key => standing.has(key));
}

/** Forget what Jev said about one ferret: an investigation is about to look at it for itself. */
export function forgetPassedOn(passedOn: readonly string[], sessionId: string): readonly string[] {
  return passedOn.filter(key => key.split('\u0000')[1] !== sessionId);
}

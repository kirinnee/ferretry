/**
 * Which pull requests may ride, and whether a train is cut now. Both are pure: the snapshot, the cache and the clock
 * come in, a decision goes out. The runner check (are the paid runners full) needs a read, so the caller makes it after
 * this says "cut" and applies `afterBusyCheck`.
 */
import type { TrainConfig } from './config.ts';
import { dependenciesOf, stackParent } from './order.ts';
import { clockText, inDay, minutesBetween, nextLocalTime, nightCutPassed, nightKey, plusMinutes } from './time.ts';
import { type CutterState, LABEL, type PrInfo, type TrainKind, type WaitReason } from './types.ts';

export const hasLabel = (pr: PrInfo, label: string): boolean => pr.labels.includes(label);

export interface Classified {
  readonly eligible: readonly PrInfo[];
  /** `ready` PRs stacked on an open `ready` parent: retarget them to the base, then wait for Ready CI. */
  readonly needsRetarget: readonly { readonly pr: PrInfo; readonly parent: number }[];
  /** Why each other `ready` PR is not eligible (one line, for `status --pr`). */
  readonly why: ReadonlyMap<number, string>;
}

/** Eligible = `ready` + `Ready CI` success on the current head + base is the train base (see the doctrine page). */
export function classify(
  prs: readonly PrInfo[],
  base: string,
  state: Pick<CutterState, 'retargeted' | 'ejectedAt'>,
  inTrain: ReadonlySet<number>,
): Classified {
  const eligible: PrInfo[] = [];
  const needsRetarget: { pr: PrInfo; parent: number }[] = [];
  const why = new Map<number, string>();
  for (const pr of prs) {
    if (!hasLabel(pr, LABEL.ready) || inTrain.has(pr.number)) continue;
    if (pr.draft) {
      why.set(pr.number, 'it is a draft');
      continue;
    }
    if (pr.baseRef !== base) {
      const parent = stackParent(pr, base, prs);
      const parentPr = parent === undefined ? undefined : prs.find(p => p.number === parent);
      if (parentPr !== undefined && hasLabel(parentPr, LABEL.ready)) {
        needsRetarget.push({ pr, parent: parentPr.number });
        why.set(pr.number, `it is stacked on #${parentPr.number}; retargeting it to ${base}`);
      } else
        why.set(
          pr.number,
          `its base is ${pr.baseRef}, not ${base}${parent === undefined ? '' : ` (stacked on #${parent}, which is not ready)`}`,
        );
      continue;
    }
    if (pr.readyCi.state !== 'success') {
      why.set(pr.number, pr.readyCi.state === 'failure' ? 'Ready CI failed' : 'Ready CI has not passed yet');
      continue;
    }
    const retargetedAt = state.retargeted[String(pr.number)];
    if (retargetedAt !== undefined && (pr.readyCi.at === undefined || pr.readyCi.at <= retargetedAt)) {
      why.set(pr.number, 'Ready CI has not rerun since it was retargeted');
      continue;
    }
    if (state.ejectedAt[String(pr.number)] === pr.headSha) {
      why.set(pr.number, 'it was ejected at this head: push a fix first');
      continue;
    }
    eligible.push(pr);
  }
  return { eligible, needsRetarget, why };
}

/** The members of an express train: the hotfix PRs plus whatever they depend on, in train order. */
export function expressMembers(
  ordered: readonly PrInfo[],
  base: string,
  all: readonly PrInfo[],
  maxSize = Infinity,
): readonly PrInfo[] {
  const want = new Set<number>();
  for (const hotfix of ordered.filter(pr => hasLabel(pr, LABEL.hotfix))) {
    const closure = new Set(want);
    const add = (pr: PrInfo): void => {
      if (closure.has(pr.number)) return;
      closure.add(pr.number);
      for (const dep of dependenciesOf(pr, base, all)) {
        const parent = ordered.find(o => o.number === dep);
        if (parent !== undefined) add(parent);
      }
    };
    add(hotfix);
    if (closure.size <= maxSize) for (const pr of closure) want.add(pr);
  }
  return ordered.filter(pr => want.has(pr.number));
}

export interface CutInput {
  readonly config: TrainConfig;
  readonly now: Date;
  /** Eligible, dependency-closed, in train order. */
  readonly ordered: readonly PrInfo[];
  /** How many `ready` PRs wait on a dependency (so an empty queue can say why). */
  readonly blocked: number;
  /** Open PRs into the base that carry `reviewing`. */
  readonly reviewing: number;
  readonly holdFile: boolean;
  readonly state: Pick<CutterState, 'followOn' | 'reviewHoldSince' | 'lastNightKey'>;
  /** The express members, when a `hotfix` PR is eligible. */
  readonly express: readonly PrInfo[];
}

export type CutDecision =
  | {
      readonly cut: true;
      readonly kind: TrainKind;
      readonly members: readonly PrInfo[];
      readonly why: string;
      /** The night this cut spends, when it is the night cut. */
      readonly nightKey?: string;
      /** A hold is over: forget when it began. */
      readonly clearReviewHold: boolean;
    }
  | {
      readonly cut: false;
      readonly reason: WaitReason;
      readonly detail: string;
      readonly nextCutAt?: Date;
      /** Waiting for the night cut, by design: the stale-ready clock does not run. */
      readonly nightWait?: true;
      /** When the review hold began (set on the tick it starts). */
      readonly reviewHoldSince?: string;
      readonly clearReviewHold: boolean;
    };

const take = (ordered: readonly PrInfo[], max: number): readonly PrInfo[] => ordered.slice(0, max);
const oldestReady = (prs: readonly PrInfo[]): string => prs.map(pr => pr.readyAt ?? pr.createdAt).sort()[0] ?? '';

/** When the next cut would happen if nothing else changed: the oldest PR's age limit, or the night cut. */
export function nextCutBy(config: TrainConfig, now: Date, ordered: readonly PrInfo[], nightSpent: boolean): Date {
  const window = { zone: config.timeZone, from: config.day.from, to: config.day.to };
  const night =
    nightSpent && !inDay(now, window)
      ? nextLocalTime(now, config.timeZone, config.day.from)
      : nextLocalTime(now, config.timeZone, config.night.cutAt);
  if (ordered.length === 0 || !inDay(now, window)) return night;
  const byAge = plusMinutes(new Date(oldestReady(ordered)), config.day.maxWaitMinutes);
  const stillDay = inDay(byAge, window) && byAge.getTime() > now.getTime();
  return stillDay ? byAge : byAge.getTime() <= now.getTime() ? now : night;
}

export function decideCut(input: CutInput): CutDecision {
  const { config, now, ordered, state } = input;
  const window = { zone: config.timeZone, from: config.day.from, to: config.day.to };
  const wait = (
    reason: WaitReason,
    detail: string,
    extra: Partial<Extract<CutDecision, { cut: false }>> = {},
  ): CutDecision => ({
    cut: false,
    reason,
    detail,
    clearReviewHold: false,
    ...extra,
  });
  const go = (
    kind: TrainKind,
    members: readonly PrInfo[],
    why: string,
    extra: { nightKey?: string } = {},
  ): CutDecision => ({
    cut: true,
    kind,
    members: take(members, config.maxSize),
    why,
    clearReviewHold: true,
    ...extra,
  });

  if (ordered.length === 0)
    return wait(
      input.blocked > 0 ? 'dependency' : 'idle',
      input.blocked > 0 ? `${input.blocked} ready PR(s) wait on a dependency` : 'nothing is ready',
      {
        nextCutAt: nextCutBy(config, now, ordered, state.lastNightKey === nightKey(now, window)),
        clearReviewHold: true,
      },
    );
  if (input.holdFile) return wait('hold-file', 'a hold file pauses cutting');
  if (input.express.length > 0) return go('express', input.express, 'a hotfix is ready');
  if (ordered.some(pr => hasLabel(pr, LABEL.now))) return go('now', ordered, `${LABEL.now} was added`);
  if (state.followOn && config.night.followOn)
    return go('follow-on', ordered, 'the previous night train landed and PRs remain');

  const key = nightKey(now, window);
  if (key === undefined) {
    const waited = minutesBetween(new Date(oldestReady(ordered)), now);
    const wants = ordered.length >= config.day.minReady || waited >= config.day.maxWaitMinutes;
    if (!wants)
      return wait('below-threshold', `${ordered.length} of ${config.day.minReady} ready`, {
        nextCutAt: nextCutBy(config, now, ordered, false),
        clearReviewHold: true,
      });
    if (input.reviewing >= config.day.reviewHold.minReviewing) {
      const since = state.reviewHoldSince ?? now.toISOString();
      if (minutesBetween(new Date(since), now) < config.day.reviewHold.maxMinutes)
        return wait(
          'review-hold',
          `${input.reviewing} PRs are in review: holding up to ${config.day.reviewHold.maxMinutes} min`,
          {
            reviewHoldSince: since,
            nextCutAt: plusMinutes(new Date(since), config.day.reviewHold.maxMinutes),
          },
        );
    }
    return go(
      'day',
      ordered,
      ordered.length >= config.day.minReady
        ? `${ordered.length} are ready`
        : `the oldest waited ${Math.floor(waited)} min`,
    );
  }

  const passed = nightCutPassed(now, window, config.night.cutAt) === true;
  if (passed && state.lastNightKey !== key)
    return go('night', ordered, `the ${config.night.cutAt} night cut`, { nightKey: key });
  return wait('below-threshold', `${ordered.length} ready, waiting for the ${config.night.cutAt} cut`, {
    nextCutAt: nextCutBy(config, now, ordered, state.lastNightKey === key),
    nightWait: true,
  });
}

/** Every cut waits while the paid runners are full, including express and train-now cuts. */
export function afterBusyCheck(decision: CutDecision, queuedMinutes: number, config: TrainConfig): CutDecision {
  if (!decision.cut) return decision;
  if (queuedMinutes <= config.busy.namespaceQueuedMinutes) return decision;
  return {
    cut: false,
    reason: 'namespace-busy',
    detail: `a runner job has been queued ${Math.floor(queuedMinutes)} min: the paid runners are full`,
    clearReviewHold: false,
  };
}

/** `status --pr`'s one line for a PR that is eligible and waiting. */
export function waitingLine(decision: CutDecision, eligibleCount: number, config: TrainConfig): string {
  if (decision.cut) return `next tick cuts a train with ${decision.members.length} PR(s)`;
  const by = decision.nextCutAt === undefined ? '' : `, next cut by ${clockText(decision.nextCutAt, config.timeZone)}`;
  if (decision.reason === 'below-threshold') return `waiting: ${eligibleCount} of ${config.day.minReady} ready${by}`;
  return `waiting (${decision.reason}): ${decision.detail}${by}`;
}

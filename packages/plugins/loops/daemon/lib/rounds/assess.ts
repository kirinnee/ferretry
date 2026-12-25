/**
 * WHO REVIEWS A TASK, AND WHAT ITS FINDINGS LEAVE. Pure: no I/O, no clock. The rules are the round rules' (`contract/round`) and are called,
 * never restated here:
 *  - findings are sorted by id before the dampener, so reach and evidence order never depend on arrival order;
 *  - the performance spec is parsed before `reviewPlan` and `dampen`, so a blank ranked parameter is refused, not guessed at.
 */
import { err, ok, type Result } from '@ferretry/std';
import {
  type DampenedRound,
  type Finding,
  type PerformanceSpec,
  PerformanceSpecSchema,
  type ReviewPlan,
  type ReviewTag,
  type Ruling,
  dampen,
  bringsNewProof,
  sameNeed,
  reviewPlan,
} from '../../../contract/index.ts';
import type { TaskFacts } from './ports.ts';

// ── who reviews ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The performance spec a task's triage ranked, parsed: a blank or empty ranked parameter is refused here. */
export const performanceOf = (facts: TaskFacts): Result<PerformanceSpec | undefined, string> => {
  if (facts.performance === undefined) return ok(undefined);
  const parsed = PerformanceSpecSchema.safeParse({ ranked: facts.performance.params, mode: facts.performance.mode });
  return parsed.success
    ? ok(parsed.data)
    : err(`the triage's ranked performance parameters are not usable: ${parsed.error.issues[0]?.message ?? 'blank'}`);
};

/** Who reviews this task and through which lenses, from its triage. Refused when the triage is not there. */
export const reviewPlanOf = (facts: TaskFacts): Result<ReviewPlan, string> => {
  if (facts.size === undefined || facts.risk === undefined)
    return err('the task has no triage record (size and risk): triage it before rounds');
  const performance = performanceOf(facts);
  if (!performance.ok) return performance;
  const tags: ReviewTag[] = [...facts.reviewTags];
  if (performance.value !== undefined && !tags.includes('performance')) tags.push('performance');
  return ok(reviewPlan(facts.size, facts.risk, tags, performance.value));
};

// ── what the findings leave ─────────────────────────────────────────────────────────────────────────────────────────────

export interface RoundFindings {
  readonly n: number;
  readonly findings: readonly Finding[];
  readonly missed: boolean;
}

const byId = (a: Finding, b: Finding): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * The dampened result of every round, oldest first, each given only what was known when it was judged: the rulings made BEFORE it
 * (a ruling is about the rounds after it) and the needs of the rounds before it. The last round also takes a ruling made in it,
 * so a lead ruling during the judgement counts now. A MISSED round holds no needs (nobody finished reading) and is not a round.
 */
export const dampenRounds = (
  rounds: readonly RoundFindings[],
  rulings: readonly Ruling[],
  rankedParams: readonly string[] | undefined,
  /** The needs of the rounds before round `n` that the pass itself does not see (closed ones): they only keep a weight (see `dampen`). */
  blockedBefore?: (n: number) => readonly Finding[],
): readonly (DampenedRound & { readonly n: number })[] => {
  const out: (DampenedRound & { readonly n: number })[] = [];
  const last = rounds.at(-1)?.n;
  for (const round of rounds) {
    if (round.missed) continue;
    const known = rulings.filter(r => (round.n === last ? r.round <= round.n : r.round < round.n));
    const result = dampen({
      findings: [...round.findings].sort(byId),
      rulings: known,
      priorNeeds: out.map(previous => previous.needs),
      ...(blockedBefore === undefined ? {} : { blockedBefore: blockedBefore(round.n) }),
      ...(rankedParams === undefined ? {} : { rankedParams }),
    });
    out.push({ ...result, n: round.n });
  }
  return out;
};

// ── the needs ledger ────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * THE NEEDS LEDGER: the run's open needs, read by the judge and handed to every fixer and reviewer; nobody re-derives them.
 *
 * A need is OPEN from the moment it is recorded until a LATER visit's verdict addresses it (`closed`: the finding ids the store
 * keeps in `need_closures`). Nothing else closes one: not a head move, not a round boundary, not a re-staff, not which commit
 * a finding was raised on. The only other holder is a lead's RULING, which locks a dispute (a ruling made in a round or after it
 * holds the needs that round and the earlier ones raised; later rounds are the dampener's, which lets a re-raise with new proof
 * through). A missed round's needs are the ledger's too: a reviewer who spoke before it stopped did raise them.
 */
export interface NeedsLedger {
  /** Every open need, in the order the rounds raised them (a finding is in one round, so each id appears once). */
  readonly open: readonly Finding[];
  /**
   * Each round's dampened result as the breaker reads it (a missed round is not a round), built from EVERY finding, closed or not: a need
   * that was resolved and came back as the next case of its issue is a repeat. The last one's needs are the ledger's (closed ones out).
   */
  readonly rounds: readonly (DampenedRound & { readonly n: number })[];
  /**
   * What the dampener's own grouping says of the open needs, for the store to keep (`need_view`): each open need once (`mergedInto`
   * null), and each finding the dampener merged into one (its id, and the open need it was merged into). A verdict that addresses an
   * open need closes it and exactly those; nothing is matched by key afterwards.
   */
  readonly view: readonly NeedViewRow[];
}

/** One row of the open-needs view: an open need (`mergedInto` null) or a finding merged into one. */
interface NeedViewRow {
  readonly id: string;
  readonly mergedInto: string | null;
}

/**
 * Whether a ruling HOLDS a need: a ruling of this round or a later one on the same issue, unless the need brings proof no ruling on that
 * issue has weighed. The dampener owns that question (`bringsNewProof`, over every ruling on the issue); this asks it too, so a need the
 * dampener let through is not silently held again here (the round would pass on a known failing test).
 */
const heldByRuling = (need: Finding, round: number, rulings: readonly Ruling[]): boolean => {
  const mine = rulings.filter(ruling => sameNeed(ruling.finding, need));
  return (
    mine.some(ruling => ruling.round >= round) &&
    !bringsNewProof(
      need,
      mine.flatMap(ruling => ruling.evidenceSeen),
    )
  );
};

export const needsLedger = (input: {
  readonly rounds: readonly RoundFindings[];
  readonly rulings: readonly Ruling[];
  readonly rankedParams: readonly string[] | undefined;
  readonly closed: ReadonlySet<string>;
}): NeedsLedger => {
  // Closures decide only what is OPEN: an addressed finding is out of every round's pile before the dampener reads it for the
  // open needs. The breaker's history is built from the UNFILTERED rounds below, because a need that was resolved and came back
  // as the next case of the same issue is exactly the repeat it exists to count.
  const kept = input.rounds.map(round => ({
    ...round,
    findings: round.findings.filter(finding => !input.closed.has(finding.id)),
  }));
  // The pass over EVERYTHING (closed ones included) says which issues were needs before: a closed need that comes back called low is
  // still a need, so the open pass is told (its own rounds no longer hold the closed finding).
  const judged = dampenRounds(input.rounds, input.rulings, input.rankedParams);
  const everything = dampenRounds(
    kept.map(round => ({ ...round, missed: false })),
    input.rulings,
    input.rankedParams,
    n => judged.filter(round => round.n < n).flatMap(round => round.needs),
  );
  const open = everything.flatMap(round => round.needs.filter(need => !heldByRuling(need, round.n, input.rulings)));
  const last = judged.at(-1);
  const openIds = new Set(open.map(need => need.id));
  const merged = everything.flatMap(round =>
    round.dropped.flatMap(drop =>
      drop.reason === 'duplicate' && drop.mergedInto !== undefined && openIds.has(drop.mergedInto)
        ? [{ id: drop.finding.id, mergedInto: drop.mergedInto }]
        : [],
    ),
  );
  return {
    open,
    view: [...open.map(need => ({ id: need.id, mergedInto: null })), ...merged],
    rounds: last === undefined ? [] : [...judged.slice(0, -1), { ...last, needs: open }],
  };
};


/**
 * THE ROUND'S JUDGEMENT, PURE (E10). Everything the runner decides from facts it has already read: which reviewers a task gets, what
 * the checks say, what the dampener leaves of the findings, and what the judge and the breaker answer. No I/O, no clock: the same
 * facts give the same answer, which is what makes a restart in the middle of a round safe. The RULES are Part C's (`contract/round`)
 * and are called, never restated here; this file only assembles their inputs the way the engine owes them:
 *  - the judge gets a SNAPSHOT of the current head (the verdicts, checks and goal proofs on it), never the history;
 *  - findings are sorted by id before the dampener, so reach and evidence order never depend on arrival order;
 *  - the performance spec is parsed before `reviewPlan` and `dampen`, so a blank ranked parameter is refused, not guessed at;
 *  - required checks are branch protection plus the spec's own names, and a read that did not answer means DO NOT JUDGE (`wait`).
 */
import { createHash } from 'node:crypto';
import type { ChecksRead, RequiredChecks } from '@ferretry/plugin-pulls/contract';
import { err, ok, type Result } from '@ferretry/std';
import {
  CI_NAMESPACE,
  type BreakerTrip,
  type DampenedRound,
  type Finding,
  type JudgeOutcome,
  type Lens,
  type MakeSpecChecks,
  type NeedMarks,
  type PerformanceSpec,
  PerformanceSpecSchema,
  type ReviewPlan,
  type ReviewTag,
  type Ruling,
  type VerdictRow,
  checkName,
  dampen,
  DEFAULT_ROUND_CAP,
  evaluateBreaker,
  evaluateStepBack,
  bringsNewProof,
  sameNeed,
  judge,
  JudgeInputSchema,
  mayArmAutoMerge,
  reviewPlan,
} from '../../../contract/index.ts';
import type { TaskFacts } from './ports.ts';

/** One check's result on the head, from a command the runner ran or from CI, under the name the judge requires. */
export interface CheckResult {
  readonly name: string;
  readonly sha: string;
  readonly status: 'pass' | 'fail' | 'pending';
}

/**
 * One result per EXACT name per commit. Two results for the same name on one sha (a re-run, or the same name read twice) resolve
 * the way GitHub does: a COMPLETED result (pass or fail) beats a pending one, and among equals the LATER one in the list wins
 * (the list is oldest first: the runner's own, then CI's, which collapsed its re-runs already). Names are compared exactly, so
 * `lint` and `lint ` stay two checks. Never throws; the order of first appearance is kept.
 */
export const latestPerName = (results: readonly CheckResult[]): readonly CheckResult[] => {
  const kept = new Map<string, CheckResult>();
  for (const result of results) {
    const key = `${result.sha}\u0000${result.name}`;
    const held = kept.get(key);
    if (held === undefined || held.status === 'pending' || result.status !== 'pending') kept.set(key, result);
  }
  return [...kept.values()];
};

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

/**
 * The lenses ONE reviewer looks through: the plan's lens list split across its reviewers, round-robin by slot, so the union is
 * every lens and no two reviewers share one (work-model: "each a different lens; widen, never intersect").
 */
export const lensesFor = (lenses: readonly Lens[], slot: number, reviewers: number): readonly Lens[] =>
  lenses.filter((_, index) => index % reviewers === slot);

// ── what the checks say ─────────────────────────────────────────────────────────────────────────────────────────────────

export type ChecksVerdict =
  | { readonly kind: 'wait'; readonly why: string }
  | {
      readonly kind: 'ready';
      readonly required: readonly string[];
      readonly checks: readonly CheckResult[];
      /** Said to the lead once: branch protection could not be read, so the spec's names stood in. */
      readonly notes: readonly string[];
    };

/** The names the spec itself requires: every command and every CI check it lists. */
const specCheckNames = (spec: MakeSpecChecks): readonly string[] => spec.checks.map(checkName);

/**
 * The checks the judge is handed. `protection` is `undefined` for a task with no repository (nothing to read), and an UNKNOWN
 * answer of any read waits: an empty set never stands in for "could not see", because the judge would then pass on nothing.
 */
export const gatherChecks = (input: {
  readonly spec: MakeSpecChecks;
  readonly head: string;
  readonly local: readonly CheckResult[];
  readonly protection: RequiredChecks | undefined;
  readonly ci: ChecksRead | undefined;
}): ChecksVerdict => {
  const notes: string[] = [];
  const names = new Set(specCheckNames(input.spec));
  const { protection } = input;
  if (protection?.kind === 'unknown')
    return { kind: 'wait', why: `branch protection could not be read (${protection.why})` };
  if (protection?.kind === 'unreadable')
    notes.push(
      `branch protection cannot be read with this account (${protection.why}): judged on the spec's own checks`,
    );
  if (protection?.kind === 'required') for (const name of protection.names) names.add(`${CI_NAMESPACE}${name}`);
  if (input.ci?.kind === 'unknown') return { kind: 'wait', why: `CI results could not be read (${input.ci.why})` };
  const remote = input.ci?.kind === 'read' ? input.ci.checks : [];
  return {
    kind: 'ready',
    required: [...names],
    // CI results live in the `ci:` namespace and the runner's own in `local:`, so no name can be both.
    // Names are carried EXACTLY as CI and branch protection spell them; two results of one name resolve to the latest completed.
    checks: latestPerName([
      ...input.local,
      ...remote.map(check => ({ name: `${CI_NAMESPACE}${check.name}`, sha: check.sha, status: check.status })),
    ]),
    notes,
  };
};

/** The required CI checks that have not settled on the head: reported `pending`, or not reported at all. */
export const unsettledChecks = (verdict: Extract<ChecksVerdict, { kind: 'ready' }>, head: string): readonly string[] =>
  verdict.required.filter(name => {
    const here = latestPerName(verdict.checks).filter(check => check.sha === head && check.name === name);
    return here.length === 0 || here.some(check => check.status === 'pending');
  });

/** A goal is proved on the head when EVERY check that names it passed on the head. */
export const goalProofs = (
  spec: MakeSpecChecks,
  checks: readonly CheckResult[],
  head: string,
): readonly { readonly id: string; readonly provedOn: string | null }[] =>
  spec.goals.map(goal => {
    const naming = spec.checks.filter(check => check.proves.includes(goal.id));
    const proved =
      naming.length > 0 &&
      naming.every(check =>
        latestPerName(checks).some(
          result => result.sha === head && result.name === checkName(check) && result.status === 'pass',
        ),
      );
    return { id: goal.id, provedOn: proved ? head : null };
  });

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

// ── the judgement ───────────────────────────────────────────────────────────────────────────────────────────────────────

export interface JudgementInput {
  readonly head: string;
  readonly spec: MakeSpecChecks;
  readonly checks: Extract<ChecksVerdict, { kind: 'ready' }>;
  /** The run's needs ledger: the judge READS it, whatever commit or visit a need was raised on. */
  readonly ledger: NeedsLedger;
  /** How many rounds were missed (they cost no round against the cap, but two trip the breaker). */
  readonly missedRounds: number;
  readonly expectedReviewers: readonly string[];
  /** Only the verdicts of THIS visit of the round, on the head: an older visit's word never counts again. */
  readonly verdicts: readonly VerdictRow[];
  readonly roundCap?: number;
  readonly deadlineMs: number | undefined;
  readonly nowMs: number;
  /** Verifiers that have not finished: an unfinished verify is a pending review (it can never pass, and blocks auto-merge). */
  readonly pendingReviewers?: readonly string[];
  /** How many CHANGES verdicts this run gave before this one, and what was open at the latest of them (the step back compares two snapshots). */
  readonly judgedBefore?: { readonly count: number; readonly marks: NeedMarks | undefined };
  /** The design review of this run was already started: the step back fires at most once. */
  readonly stepBackFired?: boolean;
}

export interface Judgement {
  readonly outcome: JudgeOutcome;
  readonly trip: BreakerTrip | null;
  /** The dampened round just judged (its needs, notes, what was dropped and why). */
  readonly round: DampenedRound | undefined;
  /** The open needs of that round, as the judge saw them. */
  readonly needs: readonly Finding[];
  /** Whether auto-merge MAY be armed on this judgement (Part C's `mayArmAutoMerge`): never while a review or verify is pending. */
  readonly mayArmAutoMerge: boolean;
}

/** A short stable digest: a stored snapshot stays small whatever long paths and ids the findings carry. */
export const digestOf = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16);

/** What the step back compares of the open needs: each issue and each file once, as digests. */
export const marksOf = (needs: readonly Finding[]): NeedMarks => ({
  issues: [...new Set(needs.map(need => digestOf(need.issue)))].sort(),
  files: [...new Set(needs.flatMap(need => (need.file === undefined ? [] : [digestOf(need.file)])))].sort(),
});

/** The files the open needs name that the snapshot before did not (by name, sorted): why the loop stepped back. */
export const unseenFiles = (before: NeedMarks | undefined, needs: readonly Finding[]): readonly string[] => {
  const known = new Set(before?.files ?? []);
  return [...new Set(needs.flatMap(need => (need.file === undefined ? [] : [need.file])))]
    .filter(file => !known.has(digestOf(file)))
    .sort();
};

/** The judge and the breaker over a snapshot of the head. Total on parsed input; an input the judge refuses is a bug, so it throws. */
export const judgeRound = (input: JudgementInput): Judgement => {
  const current = input.ledger.rounds.at(-1);
  const needs = input.ledger.open;
  const trip = evaluateBreaker({
    rounds: input.ledger.rounds.map(round => [...round.needs]),
    roundCap: input.roundCap ?? DEFAULT_ROUND_CAP,
    missedRounds: input.missedRounds,
    ...(input.deadlineMs === undefined ? {} : { deadlineMs: input.deadlineMs }),
    nowMs: input.nowMs,
  });
  // The breaker is read first and wins: the step back is asked only when nothing tripped.
  const stepBack =
    trip === null &&
    evaluateStepBack({
      changes: input.judgedBefore?.count ?? 0,
      before: input.judgedBefore?.marks,
      current: marksOf(needs),
      fired: input.stepBackFired === true,
    }) !== null;
  const parsed = JudgeInputSchema.parse({
    headSha: input.head,
    openNeeds: [...needs],
    requiredChecks: [...input.checks.required],
    checks: latestPerName(input.checks.checks).map(check => ({
      name: check.name,
      sha: check.sha,
      status: check.status,
    })),
    goals: goalProofs(input.spec, latestPerName(input.checks.checks), input.head),
    expectedReviewers: [...input.expectedReviewers],
    verdicts: input.verdicts.map(verdict => ({
      reviewer: verdict.reviewer,
      sha: verdict.sha,
      verdict: verdict.verdict,
    })),
    pendingReviewers: [...(input.pendingReviewers ?? [])],
    trip,
    stepBack,
  });
  return { outcome: judge(parsed), trip, round: current, needs, mayArmAutoMerge: mayArmAutoMerge(parsed) };
};

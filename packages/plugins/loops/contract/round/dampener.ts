/**
 * THE DAMPENER (code, work-model.md): between the reviewers and the judge. It turns a pile of raw findings into the
 * round's result and is the only place that is allowed to drop one, and every drop is listed with its reason, so
 * nothing disappears silently:
 *  0. PERFORMANCE CITATION, per finding and BEFORE anything is grouped: a performance need must name one of the spec's
 *     ranked parameters (a whole word, in its own text or its own proof). One that does not is demoted to a note and
 *     listed with the reason; it never merges into another finding, so it can neither erase a cited finding's proof
 *     nor borrow a citation from a duplicate.
 *  1. DEDUPE: the same issue at the same file + line + lens (see `identity.ts`) is one finding. The strongest one stays,
 *     the others' evidence is merged into it, and the rest are listed as dropped duplicates. PROOF KEEPS ITS PROVENANCE:
 *     an outside-diff finding with no reach path is never merged into anything, so its proof cannot gate the judge or
 *     reopen a ruling that a finding with a reach path holds.
 *  2. LOCKED RULINGS: a re-raise of a ruled dispute is dropped unless it brings NEW proof (then it is `reopened`).
 *  3. CLASSIFY (see `classify.ts`): needs, notes, and the verify queue.
 *  4. SEVERITY LOCK: one resolved severity per issue per round, whatever order the findings came in. An issue that was
 *     already open keeps the severity it had last round; a RISE needs a finding that itself brings new proof (a
 *     duplicate's proof does not lend it to a higher proposal); a DROP never happens silently (lower proposals are held
 *     at the locked severity and listed). Lowering is a ruling's job. Every location and all admissible evidence stay.
 * Gate by proof, not by round: nothing here looks at which round it is, so a round-4 need counts as much as a round-1 need.
 */
import { classifyWithReason, proofOf, type FindingClass } from './classify.ts';
import { type Evidence, type Finding, severityRank } from './finding.ts';
import { bringsNewProof, dedupeKey, evidenceKey, normalizeText, sameNeed } from './identity.ts';
import type { Ruling } from './ruling.ts';

export interface DampenerInput {
  /** Every finding every reviewer raised this round. */
  readonly findings: readonly Finding[];
  readonly rulings: readonly Ruling[];
  /**
   * Each earlier round's needs, oldest round first (the same shape as the breaker's `rounds`). The round is what makes
   * "the severity last round" well defined: findings of one round have no order among themselves.
   */
  readonly priorNeeds: readonly (readonly Finding[])[];
  /**
   * The spec's ranked performance parameters (`Performance`), when the card has any. A performance finding must cite
   * one of them as a whole word in its own text or its own proof, or it is a note: "faster" with no named parameter
   * ranks nothing, and "program" does not name RAM.
   */
  readonly rankedParams?: readonly string[];
  /**
   * Findings that were needs in an EARLIER round although they are not in `priorNeeds` (the open-needs pass leaves the closed ones
   * out of the rounds it reads, so a closed need would otherwise be forgotten). Used only for the weight question: an issue named here
   * is judged as before when it comes back called low. The severity lock and the breaker do not read it.
   */
  readonly blockedBefore?: readonly Finding[];
}

export type DropReason = 'duplicate' | 'locked-ruling';

export interface Dropped {
  readonly finding: Finding;
  readonly reason: DropReason;
  /** One sentence naming what it ran into (the finding it duplicates, or the ruling and who made it). */
  readonly detail: string;
  /** For a `duplicate`: the id of the finding it was merged into (the group's kept finding, which carries its evidence). */
  readonly mergedInto?: string;
}

export interface SeverityAdjustment {
  /** The issue's lowest finding id this round (the issue itself is one resolved severity). */
  readonly findingId: string;
  readonly from: Finding['severity'];
  readonly to: Finding['severity'];
  /** `raised`: the reviewer brought new proof and the rise stands. `held`: the locked severity was kept. */
  readonly outcome: 'raised' | 'held';
  readonly reason: string;
}

/** A proved performance finding that did not block, and why. */
export interface Demoted {
  readonly finding: Finding;
  readonly reason: string;
}

export interface DampenedRound {
  readonly needs: readonly Finding[];
  readonly notes: readonly Finding[];
  readonly verify: readonly Finding[];
  readonly dropped: readonly Dropped[];
  /** Needs turned into notes (they are also in `notes`), each with the reason. */
  readonly demoted: readonly Demoted[];
  /** Findings that matched a ruling but brought new proof, so they went on as ordinary findings. */
  readonly reopened: readonly string[];
  readonly severityAdjustments: readonly SeverityAdjustment[];
}

const CLASS_RANK: Readonly<Record<FindingClass, number>> = { need: 2, verify: 1, note: 0 };
/** Classifies one finding; the round knows which issues were needs before (see `dampen`). */
type ClassOf = (f: Finding) => FindingClass;

const strength = (f: Finding, classOf: ClassOf): readonly [number, number] => [
  CLASS_RANK[classOf(f)],
  severityRank(f.severity),
];

const stronger = (a: Finding, b: Finding, classOf: ClassOf): boolean => {
  const [ac, as] = strength(a, classOf);
  const [bc, bs] = strength(b, classOf);
  if (ac !== bc) return ac > bc;
  return as !== bs ? as > bs : a.id < b.id;
};

const mergeEvidence = (group: readonly Finding[]): readonly Evidence[] => {
  const seen = new Set<string>();
  return group
    .flatMap(f => f.evidence)
    .filter(e => {
      const key = evidenceKey(e);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
};

/** An outside-diff finding that never said how this change reaches it: its proof counts for nothing, anywhere. */
const reachBlocked = (f: Finding): boolean => f.outsideDiff && (f.reachPath ?? '').trim().length === 0;

/**
 * Collapses each group of same-issue, same-place findings to its strongest member, which keeps every member's evidence.
 * A reach-blocked finding groups only with other reach-blocked ones: merging its proof onto a finding that DOES have a
 * reach path would let a different failure it described borrow that reach and gate the judge.
 */
interface Group {
  /** The strongest member, carrying every member's evidence. */
  readonly merged: Finding;
  /** The findings as their reviewers raised them. */
  readonly members: readonly Finding[];
}

const dedupe = (
  findings: readonly Finding[],
  classOf: ClassOf,
): { kept: readonly Group[]; dropped: readonly Dropped[] } => {
  const groups = new Map<string, Finding[]>();
  for (const f of findings) {
    const key = JSON.stringify([reachBlocked(f), dedupeKey(f)]);
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  const kept: Group[] = [];
  const dropped: Dropped[] = [];
  for (const group of groups.values()) {
    const lead = group.reduce((best, f) => (stronger(f, best, classOf) ? f : best));
    const reach = lead.reachPath ?? group.find(f => f.reachPath !== undefined)?.reachPath;
    kept.push({
      merged: {
        ...lead,
        evidence: [...mergeEvidence([lead, ...group])],
        ...(reach !== undefined ? { reachPath: reach } : {}),
      },
      members: group,
    });
    for (const f of group) {
      if (f !== lead)
        dropped.push({
          finding: f,
          reason: 'duplicate',
          detail: `same issue, file, line and lens as ${lead.id}`,
          mergedInto: lead.id,
        });
    }
  }
  return { kept, dropped };
};

/** The latest ruling on an issue, with every proof any ruling on it has already weighed. */
const rulingOn = (
  f: Finding,
  rulings: readonly Ruling[],
): { readonly latest: Ruling; readonly seen: readonly Evidence[] } | undefined => {
  const mine = rulings.filter(r => sameNeed(r.finding, f));
  const latest = mine.reduce<Ruling | undefined>(
    (best, r) => (best === undefined || r.round >= best.round ? r : best),
    undefined,
  );
  return latest === undefined ? undefined : { latest, seen: mine.flatMap(r => r.evidenceSeen) };
};

/** The highest severity of a list (which is never empty where this is called). */
const highest = (severities: readonly Finding['severity'][]): Finding['severity'] =>
  severities.reduce((a, b) => (severityRank(b) > severityRank(a) ? b : a));

/**
 * One resolved severity for an issue this round, from the findings that are each a need on their own.
 *  - never raised before: the highest proposed (each proposal comes with its own proof);
 *  - was open: the locked severity (the highest of the LATEST earlier round that had it), raised only to the highest
 *    proposal made by a finding that ITSELF brings proof no earlier round saw. Proof a duplicate carries stays on the
 *    kept finding as evidence but is never the case for a rise it did not make.
 * Independent of the order of `contributors` and of the order within a round.
 */
const resolveSeverity = (
  contributors: readonly Finding[],
  history: readonly (readonly Finding[])[],
): { severity: Finding['severity']; adjustments: readonly SeverityAdjustment[] } => {
  const proposed = highest(contributors.map(c => c.severity));
  const lastRound = history.findLast(round => round.length > 0);
  if (lastRound === undefined) return { severity: proposed, adjustments: [] };
  const locked = highest(lastRound.map(p => p.severity));
  const seen = history.flat().flatMap(p => p.evidence);
  const risers = contributors.filter(c => severityRank(c.severity) > severityRank(locked) && bringsNewProof(c, seen));
  const severity = risers.length === 0 ? locked : highest([locked, ...risers.map(c => c.severity)]);
  const findingId = contributors.map(c => c.id).reduce((a, b) => (b < a ? b : a));
  const adjustments: SeverityAdjustment[] = [];
  if (severity !== locked) {
    adjustments.push({
      findingId,
      from: locked,
      to: severity,
      outcome: 'raised',
      reason: 'new proof came with the rise',
    });
  }
  if (proposed !== severity) {
    adjustments.push({
      findingId,
      from: severity,
      to: proposed,
      outcome: 'held',
      reason:
        severityRank(proposed) > severityRank(severity)
          ? 'a rise needs new proof'
          : 'a severity is not lowered silently; a ruling does that',
    });
  }
  return { severity, adjustments };
};

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/** The proof a performance finding stands on, and the text: where it may cite a ranked parameter. Code reading is no citation. */
const citableText = (f: Finding): string => normalizeText([f.text, ...proofOf(f).map(e => e.detail)].join(' '));

/** True when a performance finding names one of the spec's ranked parameters as a WHOLE WORD (or the task has none to name). */
const citesRankedParam = (f: Finding, ranked: readonly string[] | undefined): boolean => {
  if (f.lens !== 'performance' || ranked === undefined || ranked.length === 0) return true;
  const haystack = citableText(f);
  return ranked
    .map(normalizeText)
    .filter(p => p.length > 0)
    .some(p => new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegExp(p)}(?![\\p{L}\\p{N}_])`, 'u').test(haystack));
};

/** Total: any input gives a result. Same input, same output, whatever order the findings come in. */
export const dampen = (input: DampenerInput): DampenedRound => {
  // An issue that was a need in an earlier round is judged as before whatever weight it comes back with: a severity is not lowered
  // silently (a ruling does that), so "low" is taken as written only for an issue that never blocked.
  const wasNeed = new Set([...input.priorNeeds.flat(), ...(input.blockedBefore ?? [])].map(p => p.issue));
  const classOf: ClassOf = f => classifyWithReason(f, wasNeed.has(f.issue)).class;
  // 0. A performance need that cites no ranked parameter is a note on its own; it never reaches the grouping.
  const demoted: Demoted[] = [];
  const eligible: Finding[] = [];
  for (const f of input.findings) {
    if (classOf(f) === 'need' && !citesRankedParam(f, input.rankedParams)) {
      demoted.push({
        finding: f,
        reason: `performance finding names none of the ranked parameters (${(input.rankedParams ?? []).join(', ')}) in its text or its proof`,
      });
    } else eligible.push(f);
  }
  const { kept, dropped } = dedupe(eligible, classOf);
  const dropList: Dropped[] = [...dropped];
  const reopened: string[] = [];
  const live: Group[] = [];
  for (const g of kept) {
    const ruling = rulingOn(g.merged, input.rulings);
    if (ruling === undefined) live.push(g);
    // A reach-blocked finding's proof is not proof of anything yet, so it cannot reopen a ruling either.
    else if (!reachBlocked(g.merged) && bringsNewProof(g.merged, ruling.seen)) {
      reopened.push(g.merged.id);
      live.push(g);
    } else {
      dropList.push({
        finding: g.merged,
        reason: 'locked-ruling',
        detail: `ruled in round ${ruling.latest.round} by ${ruling.latest.ruledBy}: ${ruling.latest.reason}`,
      });
    }
  }
  const needGroups = live.filter(g => classOf(g.merged) === 'need');
  const issues = [...new Set(needGroups.map(g => g.merged.issue))];
  const resolved = new Map<string, Finding['severity']>();
  const severityAdjustments: SeverityAdjustment[] = [];
  for (const issue of issues) {
    const contributors = needGroups
      .filter(g => g.merged.issue === issue)
      .flatMap(g => g.members.filter(m => classOf(m) === 'need'));
    const history = input.priorNeeds.map(round => round.filter(p => sameNeed(p, { issue })));
    const r = resolveSeverity(
      contributors.length > 0 ? contributors : needGroups.filter(g => g.merged.issue === issue).map(g => g.merged),
      history,
    );
    resolved.set(issue, r.severity);
    severityAdjustments.push(...r.adjustments);
  }
  const needs: Finding[] = [];
  const notes: Finding[] = [];
  const verify: Finding[] = [];
  for (const { merged } of live) {
    const cls = classOf(merged);
    if (cls === 'need') needs.push({ ...merged, severity: resolved.get(merged.issue) ?? merged.severity });
    else if (cls === 'verify') verify.push(merged);
    else notes.push(merged);
  }
  notes.push(...demoted.map(d => d.finding));
  return { needs, notes, verify, dropped: dropList, demoted, reopened, severityAdjustments };
};

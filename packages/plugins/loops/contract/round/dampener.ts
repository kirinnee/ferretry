/**
 * THE DAMPENER (code, work-model.md): between the reviewers and the judge. It turns a pile of raw findings into the
 * round's result and is the only place that is allowed to drop one, and every drop is listed with its reason, so
 * nothing disappears silently:
 *  1. DEDUPE: the same file + line + lens (see `identity.ts`) is one finding. The strongest one stays, the others'
 *     evidence is merged into it, and the rest are listed as dropped duplicates.
 *  2. LOCKED RULINGS: a re-raise of a ruled dispute is dropped unless it brings NEW proof (then it is `reopened`).
 *  3. CLASSIFY (see `classify.ts`): needs, notes, and the verify queue.
 *  4. SEVERITY LOCK: a need that was already open keeps its severity. A RISE needs new proof; a DROP never happens
 *     silently (a lower severity from a reviewer is held at the locked one and listed). Lowering is a ruling's job.
 * Gate by proof, not by round: nothing here looks at which round it is, so a round-4 need counts as much as a round-1 need.
 */
import { classifyWithReason, type FindingClass } from './classify.ts';
import { type Evidence, type Finding, severityRank } from './finding.ts';
import { bringsNewProof, dedupeKey, sameNeed } from './identity.ts';
import type { Ruling } from './ruling.ts';

export interface DampenerInput {
  /** Every finding every reviewer raised this round. */
  readonly findings: readonly Finding[];
  readonly rulings: readonly Ruling[];
  /** Needs from earlier rounds, oldest first, so a later one's severity is the locked one. */
  readonly priorNeeds: readonly Finding[];
}

export type DropReason = 'duplicate' | 'locked-ruling';

export interface Dropped {
  readonly finding: Finding;
  readonly reason: DropReason;
  /** One sentence naming what it ran into (the finding it duplicates, or the ruling and who made it). */
  readonly detail: string;
}

export interface SeverityAdjustment {
  readonly findingId: string;
  readonly from: Finding['severity'];
  readonly to: Finding['severity'];
  /** `raised`: the reviewer brought new proof and the rise stands. `held`: the locked severity was kept. */
  readonly outcome: 'raised' | 'held';
  readonly reason: string;
}

export interface DampenedRound {
  readonly needs: readonly Finding[];
  readonly notes: readonly Finding[];
  readonly verify: readonly Finding[];
  readonly dropped: readonly Dropped[];
  /** Findings that matched a ruling but brought new proof, so they went on as ordinary findings. */
  readonly reopened: readonly string[];
  readonly severityAdjustments: readonly SeverityAdjustment[];
}

const CLASS_RANK: Readonly<Record<FindingClass, number>> = { need: 2, verify: 1, note: 0 };
const strength = (f: Finding): readonly [number, number] => [
  CLASS_RANK[classifyWithReason(f).class],
  severityRank(f.severity),
];

const stronger = (a: Finding, b: Finding): boolean => {
  const [ac, as] = strength(a);
  const [bc, bs] = strength(b);
  return ac !== bc ? ac > bc : as > bs;
};

const mergeEvidence = (group: readonly Finding[]): readonly Evidence[] => {
  const seen = new Set<string>();
  return group
    .flatMap(f => f.evidence)
    .filter(e => {
      const key = `${e.kind}|${e.detail}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
};

/** Collapses each group of same-place findings to its strongest member, which keeps every member's evidence. */
const dedupe = (findings: readonly Finding[]): { kept: readonly Finding[]; dropped: readonly Dropped[] } => {
  const groups = new Map<string, Finding[]>();
  for (const f of findings) groups.set(dedupeKey(f), [...(groups.get(dedupeKey(f)) ?? []), f]);
  const kept: Finding[] = [];
  const dropped: Dropped[] = [];
  for (const group of groups.values()) {
    const lead = group.reduce((best, f) => (stronger(f, best) ? f : best));
    const reach = lead.reachPath ?? group.find(f => f.reachPath !== undefined)?.reachPath;
    kept.push({
      ...lead,
      evidence: [...mergeEvidence([lead, ...group])],
      ...(reach !== undefined ? { reachPath: reach } : {}),
    });
    for (const f of group) {
      if (f !== lead)
        dropped.push({ finding: f, reason: 'duplicate', detail: `same file, line and lens as ${lead.id}` });
    }
  }
  return { kept, dropped };
};

const ruledOn = (f: Finding, rulings: readonly Ruling[]): Ruling | undefined =>
  rulings.find(r => sameNeed(r.finding, f));

const lockSeverity = (
  f: Finding,
  priorNeeds: readonly Finding[],
): { finding: Finding; adjustment?: SeverityAdjustment } => {
  const prior = [...priorNeeds].reverse().find(p => sameNeed(p, f));
  if (prior === undefined || prior.severity === f.severity) return { finding: f };
  const rise = severityRank(f.severity) > severityRank(prior.severity);
  if (rise && bringsNewProof(f, prior.evidence)) {
    return {
      finding: f,
      adjustment: {
        findingId: f.id,
        from: prior.severity,
        to: f.severity,
        outcome: 'raised',
        reason: 'new proof came with the rise',
      },
    };
  }
  return {
    finding: { ...f, severity: prior.severity },
    adjustment: {
      findingId: f.id,
      from: prior.severity,
      to: f.severity,
      outcome: 'held',
      reason: rise ? 'a rise needs new proof' : 'a severity is not lowered silently; a ruling does that',
    },
  };
};

/** Total: any input gives a result. Same input, same output. */
export const dampen = (input: DampenerInput): DampenedRound => {
  const { kept, dropped } = dedupe(input.findings);
  const dropList: Dropped[] = [...dropped];
  const reopened: string[] = [];
  const live: Finding[] = [];
  for (const f of kept) {
    const ruling = ruledOn(f, input.rulings);
    if (ruling === undefined) live.push(f);
    else if (bringsNewProof(f, ruling.evidenceSeen)) {
      reopened.push(f.id);
      live.push(f);
    } else {
      dropList.push({
        finding: f,
        reason: 'locked-ruling',
        detail: `ruled in round ${ruling.round} by ${ruling.ruledBy}: ${ruling.reason}`,
      });
    }
  }
  const needs: Finding[] = [];
  const notes: Finding[] = [];
  const verify: Finding[] = [];
  const severityAdjustments: SeverityAdjustment[] = [];
  for (const f of live) {
    const cls = classifyWithReason(f).class;
    if (cls === 'need') {
      const locked = lockSeverity(f, input.priorNeeds);
      needs.push(locked.finding);
      if (locked.adjustment !== undefined) severityAdjustments.push(locked.adjustment);
    } else if (cls === 'verify') verify.push(f);
    else notes.push(f);
  }
  return { needs, notes, verify, dropped: dropList, reopened, severityAdjustments };
};

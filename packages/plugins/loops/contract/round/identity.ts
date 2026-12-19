/**
 * WHEN TWO FINDINGS ARE THE SAME. Two questions, two answers, and nothing else decides either:
 *  - ACROSS rounds (a repeat, a re-raise of a ruled dispute, the severity lock, the breaker): the same ISSUE. An issue
 *    is an explicit id (`Finding.issue`) the engine keeps stable, because place and wording both drift (code moves, a
 *    reviewer rephrases) and matching on them either splits one bug in two or merges two bugs into one.
 *  - WITHIN a round (`dedupeKey`): the same issue seen at the same place by more than one reviewer.
 * PROOF is compared exactly (after the schema's trim). Case and spacing can be the whole bug, so `"admin"` and
 * `"ADMIN"` are different inputs; only a free-text DESCRIPTION is normalised, and only to dedupe an unplaced finding.
 */
import type { Evidence, Finding } from './finding.ts';
import { proofOf } from './classify.ts';

/** Lower-case and collapse white space, so a DESCRIPTION that differs only in spacing or case is the same text. */
export const normalizeText = (text: string): string => text.toLowerCase().replace(/\s+/gu, ' ').trim();

/**
 * The same issue at the same place in one lens. The key is a tagged tuple, so a placed finding and an unplaced one can
 * never collide: a finding on `ci.ts:404` and a file-level finding whose text is "404" are different keys. An unplaced
 * finding has no place to compare, so its description stands in.
 */
export const dedupeKey = (f: Finding): string =>
  JSON.stringify(
    f.file !== undefined && f.line !== undefined
      ? ['placed', f.issue, f.lens, f.file, f.line]
      : ['unplaced', f.issue, f.lens, f.file ?? null, f.line ?? null, normalizeText(f.text)],
  );

/** The same problem across rounds: the same issue id. */
export const sameNeed = (a: Pick<Finding, 'issue'>, b: Pick<Finding, 'issue'>): boolean => a.issue === b.issue;

/** Exact proof identity: the kind and the detail as written. */
export const evidenceKey = (e: Evidence): string => JSON.stringify([e.kind, e.detail]);

/** The exact-proof set of several evidence lists, for "has this been seen" checks. */
export const evidenceKeys = (...lists: readonly (readonly Evidence[])[]): ReadonlySet<string> =>
  new Set(lists.flatMap(list => list.map(evidenceKey)));

/**
 * True when `finding` brings PROOF that `seen` did not hold. Only proof counts: a re-raise that only re-reads the code
 * differently is not new evidence, and that is what stops a settled dispute from being reopened by persistence.
 */
export const bringsNewProof = (finding: Finding, seen: readonly Evidence[]): boolean => {
  const known = evidenceKeys(seen);
  return proofOf(finding).some(e => !known.has(evidenceKey(e)));
};

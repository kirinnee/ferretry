/**
 * WHEN TWO FINDINGS ARE THE SAME. Three rules need an answer, and they need different strictness, so they are two
 * functions here and nothing else decides it:
 *  - `dedupeKey`: the SAME place, seen twice in one round (file + line + lens). Strict, because merging two different
 *    bugs would silently drop one.
 *  - `sameNeed`: the same PROBLEM across rounds (a repeat, or a re-raise of a ruled dispute). Looser: a repeat is "the
 *    fix covered the cases named and the reviewer found the next case" (C64: 61 of 94 round-2+ findings), so the next
 *    case is usually the same file and lens on another line.
 */
import type { Evidence, Finding } from './finding.ts';
import { proofOf } from './classify.ts';

/** Lower-case and collapse white space, so wording that differs only in spacing or case is the same text. */
export const normalizeText = (text: string): string => text.toLowerCase().replace(/\s+/gu, ' ').trim();

/**
 * One place in one lens. A finding with no file or no line has no place to compare, so its text stands in: two
 * different unplaced findings must never merge.
 */
export const dedupeKey = (f: Finding): string =>
  f.file !== undefined && f.line !== undefined
    ? `${f.lens}|${f.file}|${f.line}`
    : `${f.lens}|${f.file ?? '-'}|${normalizeText(f.text)}`;

/** The same problem seen again: same lens and file, and the same line or the same wording. */
export const sameNeed = (a: Finding, b: Finding): boolean => {
  if (a.lens !== b.lens || a.file !== b.file) return false;
  if (a.file !== undefined && a.line !== undefined && a.line === b.line) return true;
  return normalizeText(a.text) === normalizeText(b.text);
};

const evidenceKey = (e: Evidence): string => `${e.kind}|${normalizeText(e.detail)}`;

/**
 * True when `finding` brings PROOF that `seen` did not hold. Only proof counts: a re-raise that only re-reads the code
 * differently is not new evidence, and that is what stops a settled dispute from being reopened by persistence.
 */
export const bringsNewProof = (finding: Finding, seen: readonly Evidence[]): boolean => {
  const known = new Set(seen.map(evidenceKey));
  return proofOf(finding).some(e => !known.has(evidenceKey(e)));
};

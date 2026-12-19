/**
 * A REVIEW FINDING (work-model.md, "The make-card loop"). A reviewer hands the loop findings in this one shape, and the
 * rest of the round rules (classify, dampen, judge) read nothing else. The shape carries WHAT PROOF the reviewer holds,
 * because the loop gates by proof, not by opinion: the data (C64) shows lone findings with a repro were real 15/15, and
 * that no block ever rested only on two reviewers agreeing.
 */
import { z } from 'zod';

/** What the reviewer ran or quoted. The first four are PROOF; `code-reading` is only a reason to go and look. */
export const EVIDENCE_KINDS = ['test', 'input', 'goal', 'rule', 'code-reading'] as const;
export const EvidenceKindSchema = z.enum(EVIDENCE_KINDS);
export type EvidenceKind = z.infer<typeof EvidenceKindSchema>;

/** The kinds that show a concrete failure. A finding with none of these can never block by itself. */
export const PROOF_KINDS: readonly EvidenceKind[] = ['test', 'input', 'goal', 'rule'];

/**
 * One piece of evidence. `detail` is the proof itself: the test name, the exact input and wrong output, the goal or the
 * rule quoted. It is trimmed and must not be blank, so "evidence" with nothing in it is refused at the boundary.
 */
export const EvidenceSchema = z.strictObject({
  kind: EvidenceKindSchema,
  detail: z.string().trim().min(1),
});
export type Evidence = z.infer<typeof EvidenceSchema>;

/** The lenses a review looks through. `performance` replaced `speed`; there is no alias (no back-compat). */
export const LENSES = ['spec-fit', 'rules', 'edge-cases', 'security', 'data', 'performance'] as const;
export const LensSchema = z.enum(LENSES);
export type Lens = z.infer<typeof LensSchema>;

/** Low to high. A severity is locked once a need has one (see the dampener). */
export const SEVERITIES = ['low', 'medium', 'high'] as const;
export const SeveritySchema = z.enum(SEVERITIES);
export type Severity = z.infer<typeof SeveritySchema>;

/** The order of severities, so a rise and a drop are compared without string tricks. */
export const severityRank = (severity: Severity): number => SEVERITIES.indexOf(severity);

export const FindingSchema = z.strictObject({
  /** This raise of it: unique per finding. */
  id: z.string().trim().min(1),
  /**
   * THE ISSUE this finding is about, stable across rounds and reviewers. The engine hands each reviewer the open issues
   * and a reviewer either reuses an issue id or the engine mints a new one. Everything that must know "the same problem
   * again" (rulings, repeats, the severity lock, the breaker) compares this id and nothing else: file, line and wording
   * move when code moves, so matching on them conflates two bugs or splits one.
   */
  issue: z.string().trim().min(1),
  /** Who raised it (a ferret or runtime name). */
  reviewer: z.string().trim().min(1),
  lens: LensSchema,
  file: z.string().trim().min(1).optional(),
  line: z.number().int().min(1).optional(),
  severity: SeveritySchema,
  text: z.string().trim().min(1),
  evidence: z.array(EvidenceSchema),
  /** True when the finding points at code this change did not touch (or at no file at all). */
  outsideDiff: z.boolean(),
  /** How this change reaches the code outside the diff. Without it an outside-diff finding cannot block. */
  reachPath: z.string().trim().min(1).optional(),
});
export type Finding = z.infer<typeof FindingSchema>;

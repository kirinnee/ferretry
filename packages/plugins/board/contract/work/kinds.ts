/**
 * THE WORK VOCABULARY: the four task kinds and the small closed sets triage speaks in (`work-model.md` "Nouns").
 *
 * `WorkKindSchema` is a NEW field. It sits beside the old `CardKindSchema` (bug / feature / infra / chore) and does not
 * touch it: wiring one onto the other is a later piece, so nothing reads this yet.
 *
 * WHY closed sets: every rule in this folder is a total function over these values, and a string that is not in a set is
 * refused where it enters (zod), never guessed at later.
 */
import { z } from 'zod';

/** What a task IS: find out an answer, make something kept, act in the world, or watch a probe. */
export const WORK_KINDS = ['find-out', 'make', 'act', 'watch'] as const;
export const WorkKindSchema = z.enum(WORK_KINDS);
export type WorkKind = z.infer<typeof WorkKindSchema>;

/** What a person and a ferret read for a kind (the owner, 27 Dec 2026: "Discovery is a task of its own"). The stored word of a Discovery stays `find-out`. */
const KIND_WORDS: Readonly<Record<WorkKind, string>> = {
  'find-out': 'Discovery',
  make: 'Make',
  act: 'Act',
  watch: 'Watch',
};
export const kindWord = (kind: WorkKind): string => KIND_WORDS[kind];

/** A kind as somebody types it: `discovery` is the stored `find-out`. */
export const TypedKindSchema = z.preprocess(typed => (typed === 'discovery' ? 'find-out' : typed), WorkKindSchema);

/** Triage's size. `tiny` is the old "direct": a tiny spec, not a route around the spec. */
export const WORK_SIZES = ['tiny', 'small', 'medium', 'large'] as const;
export const WorkSizeSchema = z.enum(WORK_SIZES);
export type WorkSize = z.infer<typeof WorkSizeSchema>;

/** Risk outranks size everywhere: a tiny auth change still gets the full review. */
export const RISK_LEVELS = ['low', 'medium', 'high'] as const;
export const RiskLevelSchema = z.enum(RISK_LEVELS);
export type RiskLevel = z.infer<typeof RiskLevelSchema>;

/** What kind of harm a change could do. The first four (with `hard-to-undo`) are the owner's triggers. */
export const RISK_TAGS = ['data', 'security', 'money', 'prod', 'contract', 'hard-to-undo', 'multi-repo'] as const;
export const RiskTagSchema = z.enum(RISK_TAGS);
export type RiskTag = z.infer<typeof RiskTagSchema>;

/** The risk tags that make a change hard to undo, so the owner says yes first (`whoApproves`). */
export const HARD_TO_UNDO_RISK_TAGS = ['data', 'prod', 'money', 'hard-to-undo'] as const satisfies readonly RiskTag[];

/** Whether any of the tags is one of the hard-to-undo ones. */
export const hasHardToUndoTag = (tags: readonly RiskTag[]): boolean =>
  tags.some(tag => (HARD_TO_UNDO_RISK_TAGS as readonly RiskTag[]).includes(tag));

/** A task id is opaque here: this folder never reads storage, so it never needs to know what an id looks like. */
export const WorkCardIdSchema = z.string().min(1);
export type WorkCardId = z.infer<typeof WorkCardIdSchema>;

import { z } from 'zod';

/** The bounds of a contexts file and of what is kept from it. One place, so the reader, the stored shapes and docs/ddd.md name the same numbers. */
export const CONTEXT_LIMITS = {
  /** A longer file is not read at all. */
  fileBytes: 64 * 1024,
  contexts: 40,
  name: 40,
  /** One plain sentence: a context's `desc`, a use's `for` and `through`. With the name before it, it still fits one line of a page. */
  sentence: 240,
  /** Why a border is crossed: short, because every crossing stands in the text a ferret starts with. */
  why: 160,
  folders: 20,
  folder: 200,
  uses: 20,
  /** Contexts one thing may stand in: more of them is a thing to cut in pieces. */
  perThing: 2,
  crossings: 5,
  /** The short word on a page, and the sentence behind it. */
  tag: 24,
  tagMeans: 120,
} as const;

const sentence = z.string().min(1).max(CONTEXT_LIMITS.sentence);
export const ContextNameSchema = z.string().min(1).max(CONTEXT_LIMITS.name);

/** What a context may take from another one, and the door it goes through. */
export const ContextUseSchema = z.strictObject({
  context: ContextNameSchema,
  for: sentence.optional(),
  through: sentence.optional(),
});
export type ContextUse = z.infer<typeof ContextUseSchema>;

/** A part of a project with its own meaning: what it is, which folders belong to it, what it may use of the others. */
export const ProjectContextSchema = z.strictObject({
  name: ContextNameSchema,
  desc: sentence,
  /** From the project's folder down, no `..` and no slash at either end. */
  folders: z.array(z.string().min(1).max(CONTEXT_LIMITS.folder)).max(CONTEXT_LIMITS.folders),
  uses: z.array(ContextUseSchema).max(CONTEXT_LIMITS.uses),
});
export type ProjectContext = z.infer<typeof ProjectContextSchema>;

/** A step over the border of a thing's own contexts, and why it is needed. */
export const CrossingSchema = z.strictObject({
  context: ContextNameSchema,
  why: z
    .string()
    .trim()
    .min(1)
    .max(CONTEXT_LIMITS.why)
    .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u, 'one line'),
});
export type Crossing = z.infer<typeof CrossingSchema>;

/** A task (`F12`), an item or a topic (`A7`), as its owner names it. */
export const ThingIdSchema = z.string().regex(/^[A-Z][1-9][0-9]{0,11}$/u, 'name a task (F12), an item or a topic (A7)');

/**
 * Which contexts a thing stands in, whole: `state/ddd/marks/<kind>-<id>.json`. The contexts are kept AS THEY READ when the mark was set, so
 * a page and a ferret's start need no look into the project, and a worktree that is gone takes nothing away.
 */
export const MarkFileSchema = z.strictObject({
  format: z.literal(1),
  contexts: z.array(ProjectContextSchema).min(1).max(CONTEXT_LIMITS.perThing),
  crossings: z.array(CrossingSchema).max(CONTEXT_LIMITS.crossings),
  /** The topic a task belonged to when it was marked: a topic with no mark of its own shows those of its tasks. */
  topic: ThingIdSchema.optional(),
});
export type Mark = Omit<z.infer<typeof MarkFileSchema>, 'format'>;

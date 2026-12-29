import { endpoint, endpoints } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { CONTEXT_LIMITS, ContextNameSchema, CrossingSchema, ProjectContextSchema } from './contexts.ts';

/** The contexts of the project the asking ferret works in: `file` is where they were read, from its folder down. */
export const ContextsAnswerSchema = z.object({
  file: z.string().optional(),
  contexts: z.array(ProjectContextSchema),
  /** What was left out of the file and why, or that there is no file; plain lines. */
  notes: z.array(z.string()),
});
export type ContextsAnswer = z.infer<typeof ContextsAnswerSchema>;

/** Which contexts a thing stands in: names as the ferret types them. No context takes the mark off. */
export const MarkRequestSchema = z.strictObject({
  contexts: z.array(ContextNameSchema).max(CONTEXT_LIMITS.contexts),
  crossings: z.array(CrossingSchema).max(CONTEXT_LIMITS.crossings).default([]),
});

/** The short word a page shows, and the whole sentence behind it. */
export const MarkTagSchema = z.object({ text: z.string(), means: z.string() });
export type MarkTag = z.infer<typeof MarkTagSchema>;

/**
 * What stands on a thing, as its page shows it: the word, and the lines under it; no word and no line when nothing stands there. An item with no
 * mark of its own shows the contexts of the tasks it is about; a topic, those of its tasks.
 */
export const MarkAnswerSchema = z.object({
  tag: MarkTagSchema.optional(),
  lines: z.array(z.string()),
  crosses: z.boolean(),
});
export type MarkAnswer = z.infer<typeof MarkAnswerSchema>;

export const DddEndpoints = endpoints({
  contexts: endpoint('GET /v1/ddd/contexts', { response: ContextsAnswerSchema }),
  mark: endpoint('GET /v1/ddd/marks/:id', { response: MarkAnswerSchema }),
  set: endpoint('PUT /v1/ddd/marks/:id', {
    request: MarkRequestSchema,
    maxBytes: 16 * 1024,
    response: MarkAnswerSchema,
  }),
});

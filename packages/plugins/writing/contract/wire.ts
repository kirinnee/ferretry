import { z } from 'zod';
import { MAX_WRITING_PROMPT_CHARS } from './prompt.ts';

/**
 * `GET /v1/writing` and what a write answers: the prompt in effect, whether it is the built-in one, the etag a write
 * must name, and what is wrong with the file when it is broken (the last good version stays in effect meanwhile).
 */
export const WritingDocumentSchema = z.strictObject({
  text: z.string(),
  isDefault: z.boolean(),
  etag: z.string().min(1),
  problems: z.array(z.string()),
  /**
   * Plain sentences when an edit of the file waits for the owner to confirm it (a held edit): `text` is then still the
   * OLD prompt, the one in effect, and the new words are on disk, not followed. Empty when nothing is held.
   */
  held: z.array(z.string()),
});
export type WritingDocument = z.infer<typeof WritingDocumentSchema>;

/**
 * What a save answers: the document as it reads now, and whether THIS save is the prompt in effect (`false`: it was
 * written but HELD, the old prompt stands until the owner confirms). The writer says so itself: inferring it from the
 * document's text fails when a newer save lands between this one's commit and its reply.
 */
export const WritingSavedSchema = WritingDocumentSchema.extend({ inEffect: z.boolean() });
export type WritingSaved = z.infer<typeof WritingSavedSchema>;

/** `PUT /v1/writing {text, etag}`: the owner's whole new prompt, written only if the file still has the etag read. */
export const WritingWriteSchema = z.strictObject({
  text: z.string().max(MAX_WRITING_PROMPT_CHARS),
  etag: z.string().min(1),
});
export type WritingWrite = z.infer<typeof WritingWriteSchema>;

/** The code a write that lost a race answers with (409). */
export const WRITING_CONFLICT_CODE = 'writing_conflict';

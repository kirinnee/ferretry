/**
 * THE BOOK of one task's rebuild loop (`state/loops/rebuild/<task>.json`): what the round tables have no word for. Tries, weighings,
 * the two checks' answers. One small file per task, so no table and no stored format of today's loop changes. A row names the run
 * GENERATION and the round it is about; a row of an older generation is history, never an answer to a question asked now.
 */
import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { ShaSchema } from '../round/judge.ts';
import { WeighRequestSchema } from './weigh.ts';

const At = z.strictObject({
  generation: z.number().int().min(1),
  round: z.number().int().min(1),
  at: z.number().int(),
});
const Words = (max: number) => z.string().trim().min(1).max(max);

/** One build from the base. `sha` is ONE commit: the base as its parent and the whole build as its content. */
export const TrySchema = At.extend({
  base: ShaSchema,
  /** `null` until the builder is finished. */
  sha: ShaSchema.nullable(),
  /** How often its builder was sent back for red checks. */
  sentBack: z.number().int().min(0),
  /** The quick fix changed it: the commit before that, whose reviews still speak for this one (only named tools ran). */
  tidiedFrom: ShaSchema.optional(),
});
export type Try = z.infer<typeof TrySchema>;

export const WeighingSchema = At.extend({ by: z.string().min(1).nullable(), weighing: WeighRequestSchema });
export type Weighing = z.infer<typeof WeighingSchema>;

export const CHECKPOINT_ANSWERS = ['go-on', 'cannot-be-reached', 'not-worth-it'] as const;
export const CheckpointRequestSchema = z.strictObject({ answer: z.enum(CHECKPOINT_ANSWERS), why: Words(1500) });
export type CheckpointRequest = z.infer<typeof CheckpointRequestSchema>;

export const RedesignRequestSchema = z.discriminatedUnion('answer', [
  z.strictObject({ answer: z.literal('keep'), why: Words(1500) }),
  /** One page: how it is built instead. It stays inside the plan's goals; other goals are a new plan. */
  z.strictObject({ answer: z.literal('new'), why: Words(1500), page: Words(8000) }),
]);
export type RedesignRequest = z.infer<typeof RedesignRequestSchema>;

/**
 * Rows a book keeps of each kind. A run ends at its round limit and the owner may ask for more, so a book could grow for ever: its
 * writer lets go of the oldest rows of earlier generations first, and never of a row of the run that is going on.
 */
export const BOOK_ROWS = 200;
const BOOK_BYTES = 4 * 1024 * 1024;

export const BookSchema = z.strictObject({
  tries: z.array(TrySchema).max(BOOK_ROWS),
  weighings: z.array(WeighingSchema).max(BOOK_ROWS),
  checkpoints: z.array(At.extend({ by: z.string().min(1), answer: CheckpointRequestSchema })).max(BOOK_ROWS),
  redesigns: z.array(At.extend({ by: z.string().min(1), answer: RedesignRequestSchema })).max(BOOK_ROWS),
});
export type Book = z.infer<typeof BookSchema>;

export const EMPTY_BOOK: Book = { tries: [], weighings: [], checkpoints: [], redesigns: [] };

/** A damaged book stops its own task's loop (it is never read as "nothing was found"). */
export const REBUILD_BOOKS = defineState({
  name: 'rebuild-books',
  path: 'rebuild/*.json',
  store: 'json',
  format: 1,
  maxBytes: BOOK_BYTES,
  schema: BookSchema,
});

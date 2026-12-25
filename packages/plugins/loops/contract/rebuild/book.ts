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
  /** The program judged it good. From here on the run ends as passed, whatever changes around it; only a person's stop comes before. */
  passed: z.literal(true).optional(),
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

/**
 * Where a "Repair them all" stands. `starting`: the owner pressed, the ferret is not started yet. `working`: it was started.
 * Then what the program decided when the ferret ended (the result is still to be handed in): `landed` (its commit passed the checks
 * and is on the loop's branch), `elsewhere` (it passed, but a newer run or branch means nothing was put there), `red` (the checks
 * failed: kept, not landed), `unchanged` (nothing committed), `timed-out` (stopped after its minutes), `stuck` (a step never worked).
 * `done`: the result was handed in.
 */
export const REPAIR_STATES = [
  'starting',
  'working',
  'landed',
  'elsewhere',
  'red',
  'unchanged',
  'timed-out',
  'stuck',
  'done',
] as const;
export type RepairState = (typeof REPAIR_STATES)[number];

/** One repair, keyed by the run generation and the time of the pass whose small notes it mends. */
export const RepairSchema = z.strictObject({
  generation: z.number().int().min(1),
  /** The time of the pass (ms): the one the result item the owner pressed is about. */
  at: z.number().int(),
  /** The passed commit the repair was cut from. */
  sha: ShaSchema,
  /** `null` until its ferret was started. */
  ferret: z.string().min(1).nullable(),
  /** When it began to run (not when it waited in the start line); `null` before. */
  startedAt: z.number().int().nullable(),
  state: z.enum(REPAIR_STATES),
  /** The commit the program made of the ferret's work, once it has. */
  made: ShaSchema.optional(),
  /** The checks were green on `made`: kept, so a branch that cannot be moved for ten minutes does not run them again and again. */
  green: z.literal(true).optional(),
});
export type Repair = z.infer<typeof RepairSchema>;

export const BookSchema = z.strictObject({
  tries: z.array(TrySchema).max(BOOK_ROWS),
  weighings: z.array(WeighingSchema).max(BOOK_ROWS),
  checkpoints: z.array(At.extend({ by: z.string().min(1), answer: CheckpointRequestSchema })).max(BOOK_ROWS),
  redesigns: z.array(At.extend({ by: z.string().min(1), answer: RedesignRequestSchema })).max(BOOK_ROWS),
  /** Written BEFORE the ferret is started, so a restart finds a repair that was under way. A book written before there were repairs has none. */
  repairs: z.array(RepairSchema).max(BOOK_ROWS).default([]),
});
export type Book = z.infer<typeof BookSchema>;

export const EMPTY_BOOK: Book = { tries: [], weighings: [], checkpoints: [], redesigns: [], repairs: [] };

/** A damaged book stops its own task's loop (it is never read as "nothing was found"). */
export const REBUILD_BOOKS = defineState({
  name: 'rebuild-books',
  path: 'rebuild/*.json',
  store: 'json',
  format: 1,
  maxBytes: BOOK_BYTES,
  schema: BookSchema,
});

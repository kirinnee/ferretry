/**
 * WHAT A MERGE KEEPS OF ITSELF, so that it can be taken back exactly (docs/board.md § Merging tasks): where the old task stood and, by number, what
 * went to the other one. No words of a task are in it: they stay on the old task, which is never emptied.
 *
 * A record counts only while its task still has the very drop it was made with ({@link counts}). Whoever brings that task back in another way, an
 * older build too, ends the merge by that, and no number leads anywhere wrong.
 */
import { z } from 'zod';
import { NonNegativeIntegerSchema, PositiveIntegerSchema } from '@ferretry/std';
import {
  BoardDependencySchema,
  BoardInstantSchema,
  CardActorSchema,
  CardIdSchema,
  CardPhaseSchema,
  CardStageSchema,
  CardVisibilitySchema,
  CardVisibilitySourceSchema,
  MERGE_UNDO_DAYS,
  type Task,
} from '../../../../contract/index.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

export const MergeRecordSchema = z.object({
  format: z.literal(1),
  old: CardIdSchema,
  into: CardIdSchema,
  at: BoardInstantSchema,
  by: CardActorSchema,
  why: z.string().min(1),
  until: BoardInstantSchema,
  /** The instant of the drop the record counts with. */
  droppedAt: BoardInstantSchema,
  /** Where the old task stood; `null`: it was dropped before the merge, and stays dropped after an undo. */
  was: z.object({ stage: CardStageSchema, resumeTo: CardPhaseSchema.optional() }).nullable(),
  /** The tasks under the old one that went under another; `topic`: it came to the top and took the topic along. */
  parts: z.array(z.object({ id: CardIdSchema, to: CardIdSchema.nullable(), topic: z.literal(true).optional() })),
  /** The waits of others on the old one: `moved` to the other task, taken `off`, or `kept` free as they were. */
  waits: z.array(
    z.object({
      id: CardIdSchema,
      did: z.enum(['moved', 'off', 'kept']),
      was: BoardDependencySchema,
      /** Where it stood among the waits of its task. */
      place: NonNegativeIntegerSchema,
      /** A wait on the other task that was over, and whose place the moved one took. */
      over: BoardDependencySchema.optional(),
    }),
  ),
  /** The pull requests that went along, each with the version of the plan it was linked under there. */
  prs: z.array(z.object({ url: z.string().min(1), specVersion: PositiveIntegerSchema.optional() })),
  /** Those that had ended before and are only told. */
  ended: z.array(
    z.object({ url: z.string().min(1), number: PositiveIntegerSchema, state: z.enum(['merged', 'closed']) }),
  ),
  commits: z.array(z.string().min(1)),
  docs: z.array(z.string().min(1)),
  /** The branch of the old task: `carried` where the other had none, else it stays here and the GitHub watch reads it from here. */
  branch: z.object({ name: z.string().min(1), carried: z.boolean() }).optional(),
  /** The other task was private, and a public one went into it: how it stood. Each public one keeps it, so that the last that goes gives it back. */
  hidden: z
    .object({ visibility: CardVisibilitySchema.optional(), source: CardVisibilitySourceSchema.optional() })
    .optional(),
  /** The owner's word on the old one's topic was not "go on by yourself": while the merge stands, plans of the other one come to them. */
  asks: z.boolean(),
  /** The ferrets that stood on the old one: they went along, and stand on it again when the join is taken back. */
  on: z.array(z.string().min(1)).default([]),
  /** Those of them whose own delegations went under the old one too. */
  anchored: z.array(z.string().min(1)).default([]),
  /** When it was taken back. */
  undoneAt: BoardInstantSchema.optional(),
});
export type MergeRecord = z.infer<typeof MergeRecordSchema>;

export const undoUntil = (at: string): string => new Date(Date.parse(at) + MERGE_UNDO_DAYS * DAY_MS).toISOString();

/** Whether the record still says where this task is. */
export const counts = (record: Pick<MergeRecord, 'droppedAt'>, old: Pick<Task, 'dropped'> | undefined): boolean =>
  old?.dropped?.at === record.droppedAt;

/** The name of whoever acted, as a sentence says it. */
export const actorName = (actor: MergeRecord['by']): string =>
  actor.kind === 'ferret' ? actor.name : actor.kind === 'owner' ? 'the owner' : 'Ferretry';

/** The end of the way from a task through the merges that stand: itself when there is none. A loop, which no write makes, ends the walk. */
export const endOf = (id: string, next: ReadonlyMap<string, string>): string => {
  const seen = new Set<string>([id]);
  let at = id;
  for (let to = next.get(at); to !== undefined && !seen.has(to); to = next.get(at)) {
    seen.add(to);
    at = to;
  }
  return at;
};

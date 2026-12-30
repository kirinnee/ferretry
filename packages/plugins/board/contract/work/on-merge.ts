/** THE LEAD'S WORD FOR A MERGE (docs/board.md "A merge wakes the lead"): said before, carried out by the Board once the pull requests are merged. */
import { z } from 'zod';
import { BoardInstantSchema, FerretRefSchema } from '../refs.ts';
import { CardPhaseSchema, CardStageSchema } from './phases.ts';

const PullUrlSchema = z.string().trim().min(1).max(512);

/** As it stands on the task, among its links: an older build reads past it there. */
export const OnMergeSchema = z.object({
  /** Where the task has to stand when it happens: elsewhere it is not moved. */
  from: CardStageSchema,
  to: CardPhaseSchema,
  /** The one pull request that decides, whatever the others do. Absent: the last open one. */
  pr: PullUrlSchema.optional(),
  at: BoardInstantSchema,
  /** The ferret that said it; absent: the owner. */
  by: FerretRefSchema.optional(),
});
export type OnMerge = z.infer<typeof OnMergeSchema>;

/** The word as a person reads it on the task. */
export const onMergeWords = ({ from, to, pr }: OnMerge): string =>
  `From ${from} to ${to} when ${pr === undefined ? 'its last pull request' : `PR #${pr.slice(pr.lastIndexOf('/') + 1)}`} is merged`;

export const OnMergeRequestSchema = z.union([
  z.strictObject({ to: CardPhaseSchema, from: CardStageSchema.optional(), pr: PullUrlSchema.optional() }),
  /** Takes the word back. */
  z.strictObject({ off: z.literal(true) }),
]);
export type OnMergeRequest = z.infer<typeof OnMergeRequestSchema>;

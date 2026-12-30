/** FOLLOWING A PULL REQUEST, and what the look at GitHub keeps between two looks (`state/board/pulls.json`). */
import { z } from 'zod';
import { BoardInstantSchema, CardIdSchema, FerretRefSchema } from '../refs.ts';

export const PULL_EVENTS = ['merged', 'closed', 'checks', 'review', 'comment'] as const;
export const PullEventSchema = z.enum(PULL_EVENTS);
export type PullEvent = z.infer<typeof PullEventSchema>;
export const FOLLOWED_BY_DEFAULT: readonly PullEvent[] = ['merged', 'closed', 'checks'];
/** The most pull requests one ferret follows at a time. */
export const MAX_FOLLOWS = 20;

const FollowedUrlSchema = z.string().trim().min(1).max(512);

export const FollowRequestSchema = z.strictObject({
  url: FollowedUrlSchema,
  on: z.array(PullEventSchema).min(1).max(PULL_EVENTS.length).optional(),
});
export type FollowRequest = z.infer<typeof FollowRequestSchema>;
export const UnfollowRequestSchema = z.strictObject({ url: FollowedUrlSchema });
export type UnfollowRequest = z.infer<typeof UnfollowRequestSchema>;

export const FollowSchema = z.strictObject({
  ferret: FerretRefSchema,
  url: FollowedUrlSchema,
  on: z.array(PullEventSchema).min(1),
  at: BoardInstantSchema,
  /** Per state, what the ferret has taken already: the same is not told again. */
  heard: z.record(z.string(), z.string()).optional(),
});
export type Follow = z.infer<typeof FollowSchema>;
export const FollowsResponseSchema = z.strictObject({
  follows: z.array(z.strictObject({ url: FollowedUrlSchema, on: z.array(PullEventSchema), at: BoardInstantSchema })),
});
export type FollowsResponse = z.infer<typeof FollowsResponseSchema>;

/** What was true of an open pull request at the last look, and since when, by this machine's own clock. */
export const PullSeenSchema = z.strictObject({
  head: z.string(),
  /** `before`: it was so before this machine began to look. `by`: the review that asks for changes. */
  since: z.record(
    z.string(),
    z.strictObject({ at: BoardInstantSchema, before: z.literal(true).optional(), by: z.string().optional() }),
  ),
});
export type PullSeen = z.infer<typeof PullSeenSchema>;

export const PullsFileSchema = z.strictObject({
  format: z.literal(1),
  /** When this machine began to look: what was true before it wakes nobody. */
  began: BoardInstantSchema.optional(),
  /** The pull requests that were on the board then and were not looked at since. */
  waiting: z.array(z.string()),
  /** Those of them that had never been asked about, and that GitHub says ended before then. */
  past: z.array(z.string()).default([]),
  seen: z.record(z.string(), PullSeenSchema),
  /** Per task, the merges and closes whose news its lead has taken, the newest last. */
  heard: z.record(CardIdSchema, z.array(z.string())),
  /** Tasks a merge was about to move: looked at once more, also when they are done by now. */
  owed: z.array(CardIdSchema),
  follows: z.array(FollowSchema),
});
export type PullsFile = z.infer<typeof PullsFileSchema>;

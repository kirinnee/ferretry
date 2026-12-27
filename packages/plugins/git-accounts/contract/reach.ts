import { endpoint, endpoints } from '@ferretry/kernel/contract';
import { z } from 'zod';

/**
 * "Which of my connected accounts can reach these repositories?" (setup page 7/8). It only READS (one GitHub read per account and repository, and
 * the list the daemon already holds first). It is a POST because a private repository's name does not belong in an address (logs).
 * The answer has FOUR words per account and repository, never a token or an address: `push` (may push), `read` (can only read: suggested
 * last, else a ferret fails at its first push), `none`, `unknown` (the account is signed out, the limit is used up, GitHub cannot be reached).
 */
export const MAX_REACH_REPOSITORIES = 20;
export const MAX_REACH_ACCOUNTS = 5;

const ReachRepositorySchema = z.strictObject({
  host: z.literal('github.com'),
  owner: z.string().regex(/^[A-Za-z0-9._-]{1,100}$/u),
  name: z.string().regex(/^[A-Za-z0-9._-]{1,100}$/u),
});

export const ReachRequestSchema = z.strictObject({
  repositories: z.array(ReachRepositorySchema).min(1).max(MAX_REACH_REPOSITORIES),
});
export type ReachRequest = z.infer<typeof ReachRequestSchema>;

export const REACH_WORDS = ['push', 'read', 'none', 'unknown'] as const;
export type Reach = (typeof REACH_WORDS)[number];

export const ReachAnswerSchema = z.strictObject({
  /** One row per connected account asked (at most `MAX_REACH_ACCOUNTS`, in the order of the accounts list). */
  accounts: z
    .array(
      z.strictObject({
        id: z.string().min(1),
        login: z.string().min(1),
        /** In the order of the request: `owner/name` lower-cased, and what this account can do there. */
        reach: z
          .array(z.strictObject({ repository: z.string().min(1), reach: z.enum(REACH_WORDS) }))
          .max(MAX_REACH_REPOSITORIES),
      }),
    )
    .max(MAX_REACH_ACCOUNTS),
  /** Set when a limit was used up: the time (instant) GitHub says it is back, so the page can say so. */
  limitUntil: z.string().optional(),
});
export type ReachAnswer = z.infer<typeof ReachAnswerSchema>;

export const GitReachEndpoints = endpoints({
  reach: endpoint('POST /v1/git-accounts/reach', { request: ReachRequestSchema, response: ReachAnswerSchema }),
});

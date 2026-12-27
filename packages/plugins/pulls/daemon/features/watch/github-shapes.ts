import { z } from 'zod';

/**
 * What the watch reads of GitHub's answers, and nothing more. Each shape is loose on purpose (GitHub adds fields) and
 * every field is optional where an answer without it is still usable; an item that does not parse is skipped, never
 * thrown on, so one odd PR cannot stop a project's watch.
 */
const User = z.object({ login: z.string().min(1).max(100), avatar_url: z.string().optional() });

export const RawPullSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  state: z.string(),
  draft: z.boolean().optional(),
  html_url: z.string(),
  user: User.nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  merged_at: z.string().nullable().optional(),
  head: z.object({ sha: z.string(), ref: z.string() }),
  base: z.object({ ref: z.string() }),
  requested_reviewers: z.array(User).optional(),
});
export type RawPull = z.infer<typeof RawPullSchema>;

export const RawReviewSchema = z.object({
  user: User.nullable(),
  state: z.string(),
  submitted_at: z.string().nullable().optional(),
});
export type RawReview = z.infer<typeof RawReviewSchema>;

const Signal = z.object({
  id: z.number().optional(),
  name: z.string().nullable().optional(),
  status: z.string().nullable().optional(),
  conclusion: z.string().nullable().optional(),
});
export const CheckRunsSchema = z.object({ check_runs: z.array(Signal) });
export const WorkflowRunsSchema = z.object({ workflow_runs: z.array(Signal) });

/** The repository's most recent workflow runs, any branch: all the watch reads to know CI is going where no PR is open. */
export const RepoRunsSchema = z.object({ workflow_runs: z.array(Signal) });

/** The items of a list that parse, in order. */
export function parseEach<T>(items: readonly unknown[], schema: z.ZodType<T>): T[] {
  const out: T[] = [];
  for (const item of items) {
    const parsed = schema.safeParse(item);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

/** One workflow run of the repository's latest-runs list, as far as the CI tab draws it. A run that does not parse is skipped. */
export const RawRunSchema = z.object({
  id: z.number().int().positive(),
  name: z.string().nullable().optional(),
  display_title: z.string().nullable().optional(),
  head_branch: z.string().nullable().optional(),
  event: z.string().nullable().optional(),
  status: z.string().nullable().optional(),
  conclusion: z.string().nullable().optional(),
  created_at: z.string(),
  run_started_at: z.string().nullable().optional(),
  updated_at: z.string(),
  html_url: z.string().optional(),
  actor: User.nullable().optional(),
});
export type RawRun = z.infer<typeof RawRunSchema>;

/** One commit of `GET /repos/X/commits`. */
export const RawCommitSchema = z.object({
  sha: z.string(),
  html_url: z.string().optional(),
  commit: z.object({
    message: z.string(),
    author: z.object({ date: z.string().nullable().optional() }).nullable().optional(),
    committer: z.object({ date: z.string().nullable().optional() }).nullable().optional(),
  }),
  author: User.nullable().optional(),
  committer: User.nullable().optional(),
});
export type RawCommit = z.infer<typeof RawCommitSchema>;

/**
 * What the re-run route takes and answers: the person re-runs the FAILED jobs of one GitHub Actions run from Ferretry, so a red
 * check can be started again from the phone. Strict, bounded, no token. Nothing in the answer is GitHub's own text.
 */
import { z } from 'zod';

/** Why a re-run did not start. A closed list; each is ours, none carries GitHub's text. */
export const RERUN_CODES = {
  /** GitHub says the run is still going (or already re-running): wait for it to end. */
  alreadyRunning: 'pulls_rerun_already_running',
  /** The run is too old for GitHub to run again (it keeps logs and runs for a limited time). */
  expired: 'pulls_rerun_expired',
  /** GitHub says there is nothing to re-run: no failed job in this run. */
  nothingFailed: 'pulls_rerun_nothing_failed',
} as const;

/**
 * `POST /v1/pulls/:project/:repo/runs/:runId/rerun`: no fields. The run is in the path, the account is the repository's own,
 * and the request id is the `x-fy-request-id` header (the same one Merge and the posts use).
 */
export const RerunRequestSchema = z.strictObject({});
export type RerunRequest = z.infer<typeof RerunRequestSchema>;

/**
 * `200`: GitHub accepted it (`201`): the failed jobs are starting again. `202 unknown`: the call may have reached GitHub and
 * no answer came back; the page reads the run to see (a new attempt appears when it did).
 */
export const RerunSentAnswerSchema = z.strictObject({ kind: z.literal('sent'), replayed: z.boolean() });
export const RerunUnknownAnswerSchema = z.strictObject({
  kind: z.literal('unknown'),
  replayed: z.boolean().optional(),
});
export const RerunAnswerSchema = z.discriminatedUnion('kind', [RerunSentAnswerSchema, RerunUnknownAnswerSchema]);
export type RerunAnswer = z.infer<typeof RerunAnswerSchema>;

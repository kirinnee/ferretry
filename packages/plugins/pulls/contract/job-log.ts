/**
 * A failed job's log (P4): `GET /v1/pulls/:project/:repo/jobs/:jobId/log`. The text is what GitHub's job log holds with
 * the terminal colours and the timestamps taken off, cut into the job's steps. It is private (build output can name
 * anything), so it is read on demand and never stored on disk.
 */
import { z } from 'zod';
import { CI_STATUSES } from './wire.ts';

/** The most text one step carries. */
export const JOB_LOG_STEP_MAX = 4 * 1024 * 1024;
export const JOB_LOG_NAME_MAX = 500;

/** One step of the log: its name, whether it is where the job failed, and its lines. */
export const CiLogStepSchema = z.strictObject({
  /** GitHub's step number; absent for a section found only by the log's own `##[group]` markers. */
  number: z.number().int().nonnegative().optional(),
  /** Every step this part belongs to, in the order they ran, when it is more than one: they started in the same instant. */
  numbers: z.array(z.number().int().nonnegative()).optional(),
  name: z.string().max(JOB_LOG_NAME_MAX),
  status: z.enum(CI_STATUSES).optional(),
  /** The step the job failed in (its own conclusion, else it holds an `##[error]` line when no step says so). */
  failed: z.boolean(),
  /** The step's lines joined with a newline; the first line is line 1. */
  text: z.string().max(JOB_LOG_STEP_MAX),
});
export type CiLogStep = z.infer<typeof CiLogStepSchema>;

export const CiJobLogSchema = z.strictObject({
  jobId: z.number().int().nonnegative(),
  /** In the order the steps ran; the screen opens the failed ones. */
  steps: z.array(CiLogStepSchema).max(1001),
  /** Only the end of a long log is kept: the start of the first step may be missing. */
  truncated: z.boolean(),
  /** The log was too long to read to its end: what is shown is the last part of what could be read, NOT the log's end. */
  endMissing: z.boolean(),
  /** Bytes read from GitHub (before the colours and timestamps came off). */
  totalBytes: z.number().int().nonnegative(),
});
export type CiJobLog = z.infer<typeof CiJobLogSchema>;

/** The most of a log one answer keeps (the seam's own default: the last 2 MiB). */
export const JOB_LOG_MAX_BYTES = 2 * 1024 * 1024;

import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { ProjectReposAnswerSchema } from './repos.ts';
import { ProjectRefusalSchema, ProjectRegistrationSchema } from './wire.ts';

/**
 * A clone or a repo scan that runs in the daemon, so the tab may close without stopping it (B5-19 S3, S4). `POST /v1/projects`
 * with `kind: 'clone'`, or `POST /v1/projects/:id/repos/scan`, answers at once (202) with the job in its first phase;
 * `GET /v1/projects/jobs/:id` is read about once a second.
 *
 * `percent` is only ever a number git itself printed for the CURRENT phase (`Receiving objects:  45%`), never an estimate:
 * a phase git gave no number for carries none.
 */
export const PROJECT_JOB_PHASES = [
  'connecting',
  'receiving',
  'resolving',
  'checkout',
  'registering',
  /** A repo scan, walking the project folder. */
  'scanning',
  'done',
  'failed',
] as const;
export type ProjectJobPhase = (typeof PROJECT_JOB_PHASES)[number];

/** The phases a job can still leave. */
export const isFinishedPhase = (phase: ProjectJobPhase): boolean => phase === 'done' || phase === 'failed';

/** The most jobs the daemon keeps at once (running or lately ended), and how long an ended one is kept. */
export const MAX_PROJECT_JOBS = 10;
export const PROJECT_JOB_KEPT_MS = 10 * 60 * 1000;

export const ProjectJobSchema = z.strictObject({
  id: z.uuid(),
  kind: z.enum(['clone', 'scan']),
  phase: z.enum(PROJECT_JOB_PHASES),
  /** 0–100, git's own number for the current phase. Absent when git printed none. */
  percent: z.number().int().min(0).max(100).optional(),
  /** What it is doing in git's words (`Receiving objects`), or, when `failed`, the sentence that says why. Never carries an address's credentials. */
  message: z.string().min(1).max(500).optional(),
  /**
   * A `scan`'s own counts, as it walks: folders opened so far and repositories found so far (checkouts of one repository
   * count once). Real numbers the walk holds, never an estimate; the walk has no known total, so there is no percent.
   */
  foldersChecked: z.number().int().min(0).optional(),
  reposFound: z.number().int().min(0).optional(),
  /** With `done`, for a `scan`: what `GET /v1/projects/:id/repos` answers for the same walk. */
  repos: ProjectReposAnswerSchema.optional(),
  /** With `done`, for a `clone`: the project that was made. */
  project: ProjectRegistrationSchema.optional(),
  /** With `failed`: the refusal, so a screen can tell a folder that is taken from a clone that broke. */
  refusal: ProjectRefusalSchema.optional(),
  startedAt: InstantSchema,
  endedAt: InstantSchema.optional(),
});
export type ProjectJob = z.infer<typeof ProjectJobSchema>;

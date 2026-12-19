/**
 * THE ROUND RUNNER'S WORDS (E10): what a lead sends to put a make task on rounds, what is stored of it, and what the daemon answers.
 * The round STORE's words (a round, a finding, a verdict) are `rounds.ts`; the rules that judge are `round/`. This file is only the
 * run: "this task is being driven, by this lead, with these runtimes in this folder".
 *
 * A run is started by the LEAD of the task (or the owner for a lead), never by a helper, because it starts ferrets and a lead is
 * who may. The same call is what the board's `WorkDispatch` hook (E6) makes for a make task, so the hook needs no second path.
 */
import { RuntimeNameSchema } from '@ferretry/core-ferrets/contract';
import { z } from 'zod';
import { RoundTaskSchema } from './rounds.ts';

export const ROUND_RUN_STATES = ['active', 'passed', 'tripped', 'stopped'] as const;
export const RoundRunStateSchema = z.enum(ROUND_RUN_STATES);
export type RoundRunState = z.infer<typeof RoundRunStateSchema>;

/**
 * Whether an ACTIVE run is being paused (the scheduler makes room for an emergency): `after-round` says the round it is in
 * finishes (its reviewers and fixer are not stopped) and no next round opens; `held` says that round has ended, nothing runs and
 * the run's slot is free. A pause is never terminal: a resume clears it and the next round opens.
 */
export const ROUND_RUN_PAUSES = ['none', 'after-round', 'held'] as const;
export const RoundRunPauseSchema = z.enum(ROUND_RUN_PAUSES);
export type RoundRunPause = z.infer<typeof RoundRunPauseSchema>;

const NO_CONTROL = new RegExp('^[^\\u0000-\\u001F\\u007F-\\u009F\\u2028\\u2029]+$', 'u');
const Path = z
  .string()
  .max(1000)
  .regex(NO_CONTROL, 'must not hold a control character')
  .refine(path => path.startsWith('/') && !path.split('/').includes('..'), 'an absolute path with no `..`');
const RepoPart = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9._-]+$/u, 'a GitHub owner or repository name');

/** The repository a task's pull request lives in, so the runner can read CI by commit and what branch protection requires. */
export const RoundRepoSchema = z.strictObject({ owner: RepoPart, name: RepoPart });
export type RoundRepo = z.infer<typeof RoundRepoSchema>;

/**
 * The runtime each role runs on. Two reviewers must be two different runtimes (a second pair of eyes from the same one finds the
 * same things; the lead picks runtimes of different makers, `fy recommend` lists them), and no reviewer may be the builder's.
 */
export const RoundRuntimesSchema = z
  .strictObject({
    builder: RuntimeNameSchema,
    /** Each fix round runs a FRESH ferret on this runtime; absent, the builder's runtime. */
    fixer: RuntimeNameSchema.optional(),
    reviewers: z.array(RuntimeNameSchema).min(1).max(2),
    /** The runtime of a verifier (a fresh ferret that tries to turn a code-reading finding into a test or an input); absent, the first reviewer's. */
    verifier: RuntimeNameSchema.optional(),
  })
  .superRefine((runtimes, context) => {
    if (new Set(runtimes.reviewers).size !== runtimes.reviewers.length)
      context.addIssue({
        code: 'custom',
        path: ['reviewers'],
        message: 'two reviewers must run on two different runtimes',
      });
    if (runtimes.verifier === runtimes.builder)
      context.addIssue({
        code: 'custom',
        path: ['verifier'],
        message: 'a verifier may not run on the builder’s runtime: it would believe what the builder believed',
      });
    if (runtimes.reviewers.includes(runtimes.builder))
      context.addIssue({
        code: 'custom',
        path: ['reviewers'],
        message: 'a reviewer may not run on the builder’s runtime: it would find what the builder did not',
      });
  });
export type RoundRuntimes = z.infer<typeof RoundRuntimesSchema>;

/** `POST /v1/rounds/:task/start`. The caller is the lead (a ferret) or the owner, who then names the lead. */
export const RoundStartRequestSchema = z
  .strictObject({
    /** The ferret that leads the task: the one every role is started under and that is told when rounds end. Owner's call only. */
    lead: z.string().min(1).max(100).optional(),
    /** The task's own working folder (a worktree); every role works in it and the head commit is read from it. */
    folder: Path,
    /** The branch the work is on, to read what branch protection requires of it. */
    branch: z.string().min(1).max(255).regex(NO_CONTROL).optional(),
    repo: RoundRepoSchema.optional(),
    runtimes: RoundRuntimesSchema,
  })
  .refine(request => request.repo === undefined || request.branch !== undefined, {
    path: ['branch'],
    message: 'a repository needs its branch (branch protection is read for it)',
  });
export type RoundStartRequest = z.infer<typeof RoundStartRequestSchema>;

/** What a start stores of itself: the request, minus who asked (that is the `lead`). */
export const RoundRunConfigSchema = z.strictObject({
  folder: Path,
  branch: z.string().min(1).max(255).optional(),
  repo: RoundRepoSchema.optional(),
  runtimes: RoundRuntimesSchema,
});
export type RoundRunConfig = z.infer<typeof RoundRunConfigSchema>;

export const RoundRunRowSchema = z.strictObject({
  task: RoundTaskSchema,
  project: z.string().min(1),
  lead: z.string().min(1),
  state: RoundRunStateSchema,
  /** Whether the run is being held for an emergency (see {@link ROUND_RUN_PAUSES}); `none` for a run that goes on. */
  pause: RoundRunPauseSchema,
  /** Why it ended (or why it is not moving): a sentence for the lead. */
  reason: z.string().nullable(),
  config: RoundRunConfigSchema,
  startedAt: z.number().int(),
  endedAt: z.number().int().nullable(),
  /** How many times the task's run was started (1, 2, ...): a restart is a new generation, and what an old one writes is dropped. */
  generation: z.number().int().min(1),
});
export type RoundRunRow = z.infer<typeof RoundRunRowSchema>;

export const RoundStopRequestSchema = z.strictObject({ reason: z.string().trim().min(1).max(500).optional() });
export type RoundStopRequest = z.infer<typeof RoundStopRequestSchema>;

/**
 * How long each step may take before the round counts as MISSED (a role never came back). These are the runner's own and the
 * project's `run.minutes` (loop limits) bounds a role too: the tighter of the two applies.
 */
export const ROUND_TIMES = {
  /** A builder or fixer that has not ended its work by then. */
  buildMs: 90 * 60_000,
  /** A reviewer that has not sent a verdict on the head by then. */
  reviewMs: 45 * 60_000,
  /** How long a required check may stay pending after the head is known before the lead is told which one. */
  checksGraceMs: 30 * 60_000,
  /** The most a single checkpoint command may run. */
  commandMs: 10 * 60_000,
} as const;

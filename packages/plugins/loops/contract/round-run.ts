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

/**
 * `passed` is written ONLY by the judge, in the transaction that ends its round (and it is the only state a merge proof reads). `completed`
 * is a run that ended because the Board says the task is built by someone else's hand (a lead's move, the GitHub watcher): an external
 * completion, which proves nothing about the rounds.
 */
export const ROUND_RUN_STATES = ['active', 'passed', 'completed', 'tripped', 'stopped'] as const;
export const RoundRunStateSchema = z.enum(ROUND_RUN_STATES);
export type RoundRunState = z.infer<typeof RoundRunStateSchema>;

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
    if (runtimes.reviewers.includes(runtimes.builder))
      context.addIssue({
        code: 'custom',
        path: ['reviewers'],
        message: `reviewer ${runtimes.builder} is also the builder (${runtimes.builder}): give --reviewer another runtime. \`fy runtime ls\` shows every runtime that is set up here: take one that is ready (\`fy recommend\` may leave one out). Only if that list has a single one, the owner adds a second in Settings > Runtimes.`,
      });
  });
export type RoundRuntimes = z.infer<typeof RoundRuntimesSchema>;

/** What the start of a round is refused with when it still names a runtime for the fixer or the verifier (the words are gone). */
export const FIXER_VERIFIER_GONE =
  "a fixer's and a verifier's runtime are not chosen any more: the builder's runtime repairs what the reviewers find, and the first reviewer's runtime verifies it. Send the same start without `fixer` and `verifier`";

/**
 * The runtimes of a NEW start: the builder and the reviewers, and nothing else. A `fixer` or a `verifier` is refused by one sentence
 * and nothing is written (a tool, the connector or an app open from before the update may still send them); the stored run keeps
 * the fields of a run that was started earlier ({@link RoundRuntimesSchema}).
 */
export const RoundStartRuntimesSchema = z
  .looseObject({ builder: RuntimeNameSchema, reviewers: z.array(RuntimeNameSchema).min(1).max(2) })
  .superRefine((runtimes, context) => {
    for (const key of Object.keys(runtimes)) {
      if (key === 'builder' || key === 'reviewers') continue;
      context.addIssue({
        code: 'custom',
        path: [key],
        message: key === 'fixer' || key === 'verifier' ? FIXER_VERIFIER_GONE : `${key} is not a runtime of a round`,
      });
    }
    if (new Set(runtimes.reviewers).size !== runtimes.reviewers.length)
      context.addIssue({
        code: 'custom',
        path: ['reviewers'],
        message: 'two reviewers must run on two different runtimes',
      });
    if (runtimes.reviewers.includes(runtimes.builder))
      context
        .addIssue({
          code: 'custom',
          path: ['reviewers'],
          message: `reviewer ${runtimes.builder} is also the builder (${runtimes.builder}): give --reviewer another runtime. \`fy runtime ls\` shows every runtime that is set up here: take one that is ready (\`fy recommend\` may leave one out). Only if that list has a single one, the owner adds a second in Settings > Runtimes.`,
        })
        .transform(({ builder, reviewers }) => ({ builder, reviewers }));
  });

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
    runtimes: RoundStartRuntimesSchema,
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
 * project's `run.minutes` (loop limits) bounds a role too WHEN ITS FILE NAMES ONE: then the tighter of the two applies; a file that does not
 * name it bounds nothing, so a builder has its 90 minutes and a reviewer 45.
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

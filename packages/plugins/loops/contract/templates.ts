/**
 * THE BUILT-IN LOOP TEMPLATES (PLAN §5). Data, not code: each is a loop file minus what only the person knows (`project`,
 * `runtime`) and minus `enabled` (a new loop is held for the owner; one OK covers creating and switching it on).
 * `fy loop new --from <id>` merges one into a request; the unit test parses every template into a real `LoopFile`.
 *
 * They are TS data and not `.yaml` beside the source on purpose: a compiled binary cannot read files that sit next to the
 * source tree, and the app's "new from template" screen (L4) reads the same list.
 *
 * The `event` loops continue in rounds (round 2..`maxRuns` on the same `pr:<n>` key) by the runner's per-key rule (L2);
 * the file itself names one trigger.
 */
import { z } from 'zod';
import { LoopFileSchema } from './loop-file.ts';

export const LOOP_TEMPLATE_IDS = ['review-rounds', 'babysit-pr', 'after-release', 'nightly-bench'] as const;
export const LoopTemplateIdSchema = z.enum(LOOP_TEMPLATE_IDS);
export type LoopTemplateId = z.infer<typeof LoopTemplateIdSchema>;

/** What a template fills in: every field of a loop file except the three that belong to the person or to the owner's OK. */
export const LoopTemplateBodySchema = LoopFileSchema.omit({ project: true, runtime: true, enabled: true });
export type LoopTemplateBody = z.infer<typeof LoopTemplateBodySchema>;

export interface LoopTemplate {
  readonly id: LoopTemplateId;
  /** One line for a picker. */
  readonly summary: string;
  readonly body: z.input<typeof LoopTemplateBodySchema>;
}

export const LOOP_TEMPLATES: readonly LoopTemplate[] = [
  {
    id: 'review-rounds',
    summary: 'Review each PR I open, in rounds, until it is READY',
    body: {
      title: 'Review rounds for my PRs',
      goal: 'Each PR I open reaches READY',
      on: { event: 'pr.opened' },
      brief:
        'Review the PR named in the trigger. Fix what blocks it. Finish with `fy loop report --outcome changed|nothing|blocked|needs-owner|done "<what is left>"`; report `done` when it is READY.',
      budget: { minutes: 15 },
      stop: { maxRuns: 5, haltAfter: 2 },
    },
  },
  {
    id: 'babysit-pr',
    summary: 'Fix a PR whose CI went red, until it is green',
    body: {
      title: 'Babysit red PRs',
      goal: 'A PR with failing CI goes green',
      on: { event: 'ci.failed' },
      brief:
        'Read the failing check named in the trigger, fix the cause, push, and report `changed`. Report `blocked` with the reason when it is not yours to fix, and `done` when CI is green.',
      budget: { minutes: 15 },
      stop: { maxRuns: 5, haltAfter: 2 },
    },
  },
  {
    id: 'after-release',
    summary: 'Update this machine after each release',
    body: {
      title: 'Update after each release',
      goal: 'This machine runs the newest release',
      on: { event: 'release.published' },
      brief: 'Run `fy daemon update --yes`. Report `changed` when it updated, `nothing` when it was current.',
      budget: { minutes: 10 },
      stop: { haltAfter: 2 },
    },
  },
  {
    id: 'nightly-bench',
    summary: 'Run the benchmark every night at 02:00',
    body: {
      title: 'Nightly bench',
      goal: 'The benchmark runs every night and its result is recorded',
      on: { every: '0 2 * * *' },
      brief: 'Run the benchmark task. Report `changed` with the numbers, or `blocked` with the error.',
      budget: { minutes: 30, runsPerDay: 1 },
      stop: { haltAfter: 2 },
    },
  },
];

/** The template named `id`; `undefined` for an id this build does not carry. */
export const loopTemplate = (id: string): LoopTemplate | undefined => LOOP_TEMPLATES.find(each => each.id === id);

/**
 * WHAT A LOOP BUILDS AND IS JUDGED AGAINST (pure). An approved plan gives its goals and its commands. A tiny task has no plan: the wish
 * is its one goal and the project's standing checks are its checks. A check GitHub runs cannot speak before the push, and nothing is
 * pushed here: it is never judged, it is NAMED with the pass, together with every goal only it can show.
 */
import { createHash } from 'node:crypto';
import { err, ok, type Result } from '@ferretry/std';
import { type BuiltCheck, type RebuildSettings, checkName, readMakeSpec } from '../../../contract/index.ts';
import type { TaskFacts } from '../rounds/ports.ts';
import type { LoopPlan } from './ports.ts';

type RunCheck = Extract<BuiltCheck, { kind: 'run' }>;

export interface ReadPlan extends LoopPlan {
  /** Names this version of the plan: rounds of another one are history. */
  readonly digest: string;
  readonly checks: readonly RunCheck[];
  /** What must be green on GitHub after the push. */
  readonly onGitHub: readonly { readonly name: string; readonly proves: readonly string[] }[];
}

/** A tiny task is its own plan: the ferret's word that it is tiny counts, and no approval is asked for. */
const isTiny = (facts: TaskFacts): boolean => facts.size === 'tiny' && facts.specMarkdown === undefined;

export const planOf = (
  facts: TaskFacts,
  settings: Pick<RebuildSettings, 'checks'>,
): Result<ReadPlan, readonly string[]> => {
  const title = facts.title ?? facts.task;
  if (isTiny(facts))
    return ok({
      title,
      goals: [{ id: 'G1', text: title }],
      checks: settings.checks.map(command => ({ kind: 'run', command, proves: ['G1'] })),
      onGitHub: [],
      digest: `tiny:${createHash('sha256').update(facts.task).digest('hex')}`,
    });
  if (facts.specMarkdown === undefined || facts.specDigest === undefined) return err(['the task has no plan']);
  if (!facts.specApproved) return err(['the plan has no yes (it was changed, or the yes was taken back)']);
  const spec = readMakeSpec(facts.specMarkdown);
  if (!spec.ok) return spec;
  return ok({
    title,
    markdown: facts.specMarkdown,
    goals: spec.value.goals,
    checks: spec.value.checks.filter((check): check is RunCheck => check.kind === 'run'),
    onGitHub: spec.value.checks.flatMap(check =>
      check.kind === 'check' ? [{ name: check.name, proves: check.proves }] : [],
    ),
    digest: facts.specDigest,
  });
};

/** The goals nothing on this computer can show: named with the pass, not judged. */
export const shownOnlyOnGitHub = (plan: Pick<ReadPlan, 'goals' | 'checks' | 'onGitHub'>): readonly string[] =>
  plan.goals
    .map(goal => goal.id)
    .filter(
      id =>
        plan.onGitHub.some(check => check.proves.includes(id)) && !plan.checks.some(check => check.proves.includes(id)),
    );

/** A goal is shown when every command that proves it passed; `passed` holds the names of the commands that did, on this very commit. */
export const goalsShown = (
  plan: Pick<ReadPlan, 'goals' | 'checks' | 'onGitHub'>,
  passed: ReadonlySet<string>,
): readonly { readonly id: string; readonly shown: boolean }[] =>
  plan.goals.map(goal => ({
    id: goal.id,
    shown: plan.checks.filter(check => check.proves.includes(goal.id)).every(check => passed.has(checkName(check))),
  }));

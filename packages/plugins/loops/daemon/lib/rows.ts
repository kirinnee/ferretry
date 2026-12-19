/** Rows as the contract reads them: a loop's row joined to its file in effect, a run's stored columns, a config write's answer. */
import { ApiError } from '@ferretry/kernel/contract';
import type { ConfigWriteOutcome } from '@ferretry/kernel/contract';
import { instantFromEpochMs } from '@ferretry/std';
import {
  type LoopFile,
  type LoopRow,
  LoopRowSchema,
  type LoopWriteAnswer,
  type RunRow,
  RunRowSchema,
} from '../../contract/index.ts';
import type { LoopRecord, StoredRun } from './store.ts';

const instant = (ms: number | null) => (ms === null ? null : instantFromEpochMs(ms));

/** The loop a screen shows: the row's state beside the file in effect (the file is the truth about what the loop IS). */
export const loopRow = (record: LoopRecord, definition: LoopFile): LoopRow =>
  LoopRowSchema.parse({
    id: record.id,
    slug: record.slug,
    title: definition.title,
    state: record.state,
    nextAt: instant(record.nextAt),
    failClass: record.failClass,
    failStreak: record.failStreak,
    creator: record.creator,
    project: definition.project,
    configEtag: (record.configEtag ?? 'none').slice(0, 128),
    goal: definition.goal,
    definition,
  });

export const runRow = (run: StoredRun): RunRow =>
  RunRowSchema.parse({
    ...run,
    startedAt: instant(run.startedAt),
    deadlineAt: instant(run.deadlineAt),
    endedAt: instant(run.endedAt),
  });

/**
 * What the kernel's config writer did, as the caller is told it. `written` is in effect now; `held` waits for the owner (the
 * tighter file stays in effect); a refusal is a 400 naming the located problems; a conflict is a 409. Never a value.
 */
export const answerOf = (
  loop: { readonly id: string; readonly slug: string },
  outcome: ConfigWriteOutcome,
): LoopWriteAnswer => {
  if (outcome.kind === 'written')
    return { id: loop.id, slug: loop.slug, outcome: 'applied', sentences: [...outcome.loosened] };
  if (outcome.kind === 'held')
    return { id: loop.id, slug: loop.slug, outcome: 'held', sentences: [...outcome.sentences] };
  if (outcome.kind === 'conflict')
    throw new ApiError(
      409,
      `${loop.slug}.yaml changed since it was read; nothing was saved. Read it again.`,
      'conflict',
    );
  const problems = outcome.issues.map(issue => `${issue.path} ${issue.message}`.trim()).slice(0, 5);
  throw new ApiError(
    400,
    `${loop.slug}.yaml was not changed (${outcome.reason})${problems.length === 0 ? '' : `: ${problems.join('; ')}`}`,
    'invalid',
  );
};

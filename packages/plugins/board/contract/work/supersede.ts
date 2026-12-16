/**
 * SUPERSEDE: a change of mind (`work-model.md` "Supersede").
 *
 * New owner words that contradict an approved spec make a NEW spec version that supersedes the old. Running work stops at
 * the next safe point (the end of the current round, never mid-commit), the branch is kept, and the children are
 * re-triaged against the new spec: keep, move or drop, listed for the lead. Rulings and approvals tied to the old version
 * are void.
 *
 * This is a PLANNER: it reads a snapshot of the task tree and says what must happen. It changes nothing and never reads
 * storage, so the daemon applies the plan and a test can prove it.
 */
import { z } from 'zod';
import { type BoardResult, boardErr, boardOk } from '../refs.ts';
import { CardStageSchema, isTerminalStage } from './phases.ts';
import { WorkCardIdSchema, type WorkCardId } from './kinds.ts';

/** A task's spec at one version. The version is a count, so the new one is the old plus one. */
export const SpecVersionSchema = z.strictObject({ task: WorkCardIdSchema, version: z.number().int().positive() });
export type SpecVersion = z.infer<typeof SpecVersionSchema>;

/** One task as the planner sees it. `running` is whether a ferret is working on it right now. */
export const TreeNodeSchema = z.strictObject({
  id: WorkCardIdSchema,
  parent: WorkCardIdSchema.nullable(),
  stage: CardStageSchema,
  running: z.boolean(),
});
export type TreeNode = z.infer<typeof TreeNodeSchema>;

export type SupersedeRefusalCode = 'no-new-words' | 'unknown-task' | 'already-finished';
export interface SupersedeRefusal {
  readonly code: SupersedeRefusalCode;
  readonly reason: string;
}

export interface SupersedePlan {
  /** Work stops here and nowhere else: never mid-commit. */
  readonly stopAt: 'end-of-round';
  /** Rulings made under the old version no longer bind. */
  readonly voidRulings: true;
  /** Approvals given to the old version no longer count. */
  readonly voidApprovals: true;
  /** The branch of the old version is kept, not deleted. */
  readonly keepBranch: true;
  readonly newVersion: SpecVersion;
  /** Tasks (the task itself and its descendants) with a ferret running, to stop at the end of the round. */
  readonly stopRunning: readonly WorkCardId[];
  /** Every unfinished descendant, parents before children: the lead lists each as keep / move / drop. */
  readonly childrenToRetriage: readonly WorkCardId[];
}

/** The unfinished descendants of `root`, breadth first, each once (a snapshot with a loop cannot make this spin). */
const descendants = (root: WorkCardId, tree: readonly TreeNode[]): readonly TreeNode[] => {
  const found: TreeNode[] = [];
  const seen = new Set<WorkCardId>([root]);
  let frontier: readonly WorkCardId[] = [root];
  while (frontier.length > 0) {
    const parents = new Set(frontier);
    const next = tree.filter(node => node.parent !== null && parents.has(node.parent) && !seen.has(node.id));
    for (const node of next) seen.add(node.id);
    found.push(...next.filter(node => !isTerminalStage(node.stage)));
    frontier = next.map(node => node.id);
  }
  return found;
};

/** Plan a supersede of `old` by `newWords` against a snapshot of the task tree. */
export const supersede = (
  old: SpecVersion,
  newWords: string,
  tree: readonly TreeNode[],
): BoardResult<SupersedePlan, SupersedeRefusal> => {
  if (newWords.trim() === '') {
    return boardErr({
      code: 'no-new-words',
      reason: 'a change of mind needs the new words that contradict the old spec',
    });
  }
  const task = tree.find(node => node.id === old.task);
  if (task === undefined) return boardErr({ code: 'unknown-task', reason: `task ${old.task} is not in the tree` });
  if (isTerminalStage(task.stage)) {
    return boardErr({
      code: 'already-finished',
      reason: `task ${old.task} is ${task.stage}: a finished task is not superseded`,
    });
  }
  const below = descendants(old.task, tree);
  return boardOk({
    stopAt: 'end-of-round',
    voidRulings: true,
    voidApprovals: true,
    keepBranch: true,
    newVersion: { task: old.task, version: old.version + 1 },
    stopRunning: [task, ...below].filter(node => node.running).map(node => node.id),
    childrenToRetriage: below.map(node => node.id),
  });
};

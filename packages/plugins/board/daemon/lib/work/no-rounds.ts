/**
 * WHY NO REVIEW CAN RUN for a task (`WhyNoRounds`, the one question `review-gate.ts` asks). Three facts, each read where it lives and
 * NEVER guessed: a fact that cannot be read counts as "rounds are possible".
 *
 * - `no-git`: the holder's folder has no git, and a round reviews a commit.
 * - `one-runtime`: whoever runs the rounds says this machine has no second runtime to review on (its own rule, so it is asked).
 * - `empty-part`: the plan was split, every task it was split into is finished, and nothing was committed for the task itself.
 */
import { specPhaseFacts, type Task, type TaskId } from '../../../contract/index.ts';
import { taskCategory } from '../board/graph.ts';
import type { RealChange } from './real-change.ts';
import type { NoRoundsWhy, WhyNoRounds } from './review-gate.ts';

export interface NoRoundsPorts {
  readonly get: (id: TaskId) => Promise<Task | undefined>;
  readonly childrenOf: (ids: readonly TaskId[]) => Promise<readonly Task[]>;
  readonly change: (task: Task) => Promise<RealChange>;
  /** Whether the machine lacks a second runtime to review on; `undefined` when nobody can say. */
  readonly oneRuntime: () => Promise<boolean | undefined>;
  readonly nowMs: () => number;
}

/** How long an answer stands: a refusal asks twice (once for the owner's item, once in the move's own write), and git is not free. */
const KEEP_MS = 5_000;

const finished = (task: Task): boolean => {
  const category = taskCategory(task);
  return category === 'shipped' || category === 'verify' || category === 'closed';
};

export const whyNoRounds = (ports: NoRoundsPorts): WhyNoRounds => {
  const kept = new Map<TaskId, { readonly at: number; readonly why: Promise<NoRoundsWhy | undefined> }>();
  const emptyPart = async (task: Task, change: RealChange): Promise<boolean> => {
    if (change.kind !== 'read' || change.uncommitted.length > 0) return false;
    if (!specPhaseFacts(task.work.kind, task.work.spec?.markdown ?? '').splits) return false;
    const children = (await ports.childrenOf([task.id])).filter(child => child.dropped === null);
    if (children.length === 0 || !children.every(finished)) return false;
    // In a folder the helpers shared, a commit linked to a finished part is that part's own work.
    const theirs = children.flatMap(child => child.links.commits);
    return change.commits.every(sha => theirs.some(commit => sha.startsWith(commit)));
  };
  const ask = async (id: TaskId): Promise<NoRoundsWhy | undefined> => {
    const task = await ports.get(id);
    if (task === undefined) return undefined;
    const change = await ports.change(task);
    if (change.kind === 'unread' && change.lacks === 'git') return 'no-git';
    if ((await ports.oneRuntime().catch(() => undefined)) === true) return 'one-runtime';
    return (await emptyPart(task, change)) ? 'empty-part' : undefined;
  };
  return async id => {
    const now = ports.nowMs();
    for (const [task, answer] of kept) if (now - answer.at >= KEEP_MS) kept.delete(task);
    const had = kept.get(id);
    if (had !== undefined) return await had.why;
    const why = ask(id);
    kept.set(id, { at: now, why });
    return await why;
  };
};

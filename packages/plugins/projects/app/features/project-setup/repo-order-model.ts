/**
 * THE REPO ORDER AS DATA (no React, no calls): the list Settings › Repos draws, and what one press of "move up" or "move
 * down" does to it. The order is the project's merge order: the first repository's pull request merges first.
 */
import { type ProjectRepo, repoMergeOrder } from '../../../contract/index.ts';

/** The repositories that are listed, in merge order: what is saved, then what a scan found and nobody named. */
export const listedRepos = (
  found: readonly Pick<ProjectRepo, 'remote'>[] | undefined,
  saved: readonly string[] | undefined,
): readonly string[] => repoMergeOrder(found, saved);

/** The list with the repository at `index` moved one place (`-1` up, `1` down); the same list when it cannot move. Total. */
export const moveRepo = (order: readonly string[], index: number, by: -1 | 1): readonly string[] => {
  const to = index + by;
  const item = order[index];
  const other = order[to];
  if (item === undefined || other === undefined) return order;
  const next = [...order];
  next[index] = other;
  next[to] = item;
  return next;
};

/** Whether the list is the order a scan found them in, so there is nothing to keep. */
export const isFoundOrder = (
  order: readonly string[],
  found: readonly Pick<ProjectRepo, 'remote'>[] | undefined,
): boolean => order.join('\n') === repoMergeOrder(found, undefined).join('\n');

/** The one line under the list: what the order does. */
export const REPO_ORDER_NOTE =
  'One task can change several repos. Its pull requests merge top to bottom: the first repo merges first.';

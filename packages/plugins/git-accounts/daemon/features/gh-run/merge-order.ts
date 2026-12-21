/**
 * How the runner reaches Board's merge gate. Pulls is the ONE reader of the gate's waits (task waits and repo waits, said in
 * one place), so this only decides what to answer when Pulls is not there: with a Board present its waits cannot be read, and
 * that is `unknown` (the merge is refused, saying so), never `free`. With no Board there are no tasks, so nothing can hold a
 * merge and the answer is `free`.
 */
import type { MergeHold, PullsApi } from '@ferretry/plugin-pulls/contract';

export interface MergeOrderPorts {
  readonly pulls: () => Pick<PullsApi, 'mergeOrder'> | undefined;
  /** Whether a Board is provided right now (its value is never read here). */
  readonly board: () => unknown;
}

export const mergeOrderVia =
  (ports: MergeOrderPorts) =>
  async (repo: { readonly owner: string; readonly name: string }, number: number): Promise<MergeHold> => {
    const reader = ports.pulls();
    if (reader !== undefined) return await reader.mergeOrder(repo, number);
    return ports.board() === undefined ? { kind: 'free' } : { kind: 'unknown' };
  };

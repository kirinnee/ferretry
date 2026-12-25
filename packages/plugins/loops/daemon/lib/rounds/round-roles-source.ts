/**
 * What the round runner tells the board about the machine (hook `board.round-roles`, declared by Board): whether a review can run here at all,
 * on which runtimes, and whether one ever ran for a task.
 */
import type { RoundRolesSource } from '@ferretry/plugin-board/contract';
import type { RoundStore } from '../round-store.ts';

/** One runtime of the machine, and whether it can launch now. */
export interface RuntimeHere {
  readonly name: string;
  readonly usable: boolean;
}

export const roundRolesSource = (
  rounds: Partial<Pick<RoundStore, 'latestRoundMeta'>>,
  /** The machine's runtimes; it throws when they cannot be read. */
  runtimes?: () => Promise<readonly RuntimeHere[]>,
): RoundRolesSource => ({
  // A reviewer may not run on the builder's runtime (`RoundRuntimesSchema`): with one runtime no round can start.
  ...(runtimes === undefined
    ? {}
    : {
        oneRuntime: async () => new Set((await runtimes()).map(each => each.name)).size < 2,
        runtimes: async () => (await runtimes()).filter(each => each.usable).map(each => each.name),
      }),
  ...(rounds.latestRoundMeta === undefined
    ? {}
    : { started: async (task: string) => (await rounds.latestRoundMeta?.(task)) !== undefined }),
});

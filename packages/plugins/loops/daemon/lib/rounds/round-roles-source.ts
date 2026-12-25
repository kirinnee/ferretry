/**
 * The live ferrets of every round, as the board's planner asks for them (hook `board.round-roles`, declared by Board). Loops
 * answers from the roles the runner recorded and not yet seen ended, kept to the ferrets of the board's ONE roster snapshot.
 */
import type { RoundRole, RoundRolesSource } from '@ferretry/plugin-board/contract';
import { type RoundStore, UNENDED_ROLES_MAX } from '../round-store.ts';

/** One runtime of the machine, and whether it can launch now. */
export interface RuntimeHere {
  readonly name: string;
  readonly usable: boolean;
}

export const roundRolesSource = (
  rounds: Pick<RoundStore, 'unendedRoles'> & Partial<Pick<RoundStore, 'latestRoundMeta'>>,
  /** The machine's runtimes; it throws when they cannot be read. */
  runtimes?: () => Promise<readonly RuntimeHere[]>,
  /** The tasks whose watch is active; it throws when they cannot be read. */
  watched?: () => Promise<readonly string[]>,
): RoundRolesSource => ({
  ...(watched === undefined ? {} : { watched }),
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
  async liveRoles(roster: ReadonlySet<string>): Promise<readonly RoundRole[]> {
    const roles = await rounds.unendedRoles();
    // A full page may have left roles out: part of the answer is no answer, so the board treats capacity as unknown.
    if (roles.length >= UNENDED_ROLES_MAX)
      throw new Error(`the round roles list is full (${UNENDED_ROLES_MAX}): some live roles may be missing`);
    return (
      roles
        .filter(role => roster.has(role.ferret))
        // A role of a round that has closed still holds its place; it only stops filling the run's reservation (the board reads `open: false`).
        .map(role => ({
          task: role.task,
          ferret: role.ferret,
          project: role.project,
          ...(role.open === 0 ? { open: false } : {}),
        }))
    );
  },
});

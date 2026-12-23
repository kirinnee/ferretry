import { dirname, resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/** The files the proof may reach, by package and area: Core's real trash, purge and git world, and Tidy's real verdict. */
const TARGETS: readonly (readonly [pkg: string, area: string, file: string])[] = [
  ['@ferretry/core-ferrets', 'daemon', 'daemon/modules/worktrees.ts'],
  ['@ferretry/core-ferrets', 'daemon', 'daemon/adapters/worktrees/quarantine.ts'],
  ['@ferretry/core-ferrets', 'daemon', 'daemon/lib/worktrees/ferret-folders.ts'],
  ['@ferretry/core-ferrets', 'daemon', 'daemon/lib/worktrees/trash-policy.ts'],
  ['@ferretry/core-ferrets', 'daemon', 'daemon/lib/worktrees/types.ts'],
  ['@ferretry/core-ferrets', 'tests', 'tests/support/daemon/worktree-world.ts'],
  ['@ferretry/core-ferrets', 'tests', 'tests/integration/daemon/support/repository.ts'],
  ['@ferretry/plugin-tidy', 'daemon', 'daemon/lib/worktrees/service.ts'],
];

/**
 * The data-safety proof of the automatic work-folder cleanup (proof cases machine-10 and machine-16) must run Warden's real hourly
 * feature over Tidy's real verdict and Core's real trash and purge on a real repository: a contract fake of any of the three
 * would prove only the fake. One named test file, eight exact targets, no glob.
 */
export function wardenWorktreeTrashExemption(edge: ImportEdge): boolean {
  if (
    edge.fromArea !== 'tests' ||
    edge.fromPkg.name !== '@ferretry/plugin-warden' ||
    edge.from !== resolve(edge.fromPkg.dir, 'tests/integration/worktree-trash-proof.test.ts') ||
    edge.toPkg === undefined
  )
    return false;
  const target = resolve(dirname(edge.from), edge.specifier);
  const toPkg = edge.toPkg;
  return TARGETS.some(
    ([pkg, area, file]) => toPkg.name === pkg && edge.toArea === area && target === resolve(toPkg.dir, file),
  );
}

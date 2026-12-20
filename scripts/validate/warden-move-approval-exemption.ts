import { dirname, resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * Warden's one approval-race integration test needs the real Asks queue, database and archive transition.
 * Only that named test may import these two Asks files; production halves and neighboring tests stay contract-only.
 */
export function wardenMoveApprovalExemption(edge: ImportEdge): boolean {
  // The move regression must read actual session documents through Ferrets' composed port, not a fake launchOf.
  if (
    edge.fromArea === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-warden' &&
    edge.from === resolve(edge.fromPkg.dir, 'tests/integration/auto-move.test.ts') &&
    edge.toPkg?.name === '@ferretry/core-ferrets' &&
    edge.toArea === 'tests' &&
    resolve(dirname(edge.from), edge.specifier) ===
      resolve(edge.toPkg.dir, 'tests/unit/daemon/ferrets/route-fixture.ts')
  )
    return true;
  if (
    edge.fromArea !== 'tests' ||
    edge.fromPkg.name !== '@ferretry/plugin-warden' ||
    edge.from !== resolve(edge.fromPkg.dir, 'tests/integration/move-approval-veto.test.ts') ||
    edge.toPkg?.name !== '@ferretry/core-asks'
  )
    return false;
  const target = resolve(dirname(edge.from), edge.specifier);
  return (
    (edge.toArea === 'tests' && target === resolve(edge.toPkg.dir, 'tests/support/daemon/asks-db-rig.ts')) ||
    (edge.toArea === 'daemon' && target === resolve(edge.toPkg.dir, 'daemon/adapters/store/retention-db.ts'))
  );
}

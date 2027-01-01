import { dirname, resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';
import { wardenOnePressExemption } from './warden-one-press-exemption.ts';

/**
 * Warden's named integration tests that reach into another package: the spend-cap proof (the real Usage half) and the
 * approval-race test, which needs the real Asks queue, database and archive transition.
 * Only that named test may import these two Asks files; production halves and neighboring tests stay contract-only.
 */
export function wardenMoveApprovalExemption(edge: ImportEdge): boolean {
  // The one-press save's real-stack proof (its own file, its own reason).
  if (wardenOnePressExemption(edge)) return true;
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
  // The spend-cap proof composes the REAL Usage daemon half with the real Warden: a fake of Usage could not prove that what Usage
  // publishes is what the Warden hears. Only that named test may import that one file.
  if (
    edge.fromArea === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-warden' &&
    edge.from === resolve(edge.fromPkg.dir, 'tests/integration/spend-cap-composed.test.ts') &&
    edge.toPkg?.name === '@ferretry/plugin-usage' &&
    edge.toArea === 'daemon' &&
    resolve(dirname(edge.from), edge.specifier) === resolve(edge.toPkg.dir, 'daemon/index.ts')
  )
    return true;
  // The hour before automatic moves: a question that is taken back while the owner answers it needs the same real store of Asks, and only that.
  if (
    edge.fromArea === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-warden' &&
    edge.from === resolve(edge.fromPkg.dir, 'tests/integration/moves-after-the-hour.test.ts') &&
    edge.toPkg?.name === '@ferretry/core-asks' &&
    edge.toArea === 'tests' &&
    resolve(dirname(edge.from), edge.specifier) === resolve(edge.toPkg.dir, 'tests/support/daemon/asks-db-rig.ts')
  )
    return true;
  // The question that lists the logins: its options, its context and the answer read back must be proved on the real store of Asks (the size limits of a real
  // choice are the point of the row with fourteen logins), and only that.
  if (
    edge.fromArea === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-warden' &&
    edge.from === resolve(edge.fromPkg.dir, 'tests/integration/move-card-choice.test.ts') &&
    edge.toPkg?.name === '@ferretry/core-asks' &&
    edge.toArea === 'tests' &&
    resolve(dirname(edge.from), edge.specifier) === resolve(edge.toPkg.dir, 'tests/support/daemon/asks-db-rig.ts')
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

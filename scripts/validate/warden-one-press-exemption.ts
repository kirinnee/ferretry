import { dirname, resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/** The one test that may reach exactly these files, by path; no glob. */
const TEST = 'tests/integration/one-press-act.test.ts';
const FILES: readonly (readonly [string, string])[] = [
  // Access's real passkey ceremonies and step-up service: the unlock on opening and a proof stamped for an act, as the app makes them.
  ['@ferretry/plugin-access', 'daemon/lib/proof/binary.ts'],
  ['@ferretry/plugin-access', 'daemon/step-up-provider.ts'],
  ['@ferretry/plugin-access', 'tests/support/daemon/step-up-fixture.ts'],
  ['@ferretry/plugin-access', 'tests/support/daemon/passkey-authenticator.ts'],
  // Gate's PRODUCTION admission, its step-up witness and the route-declaration helper of its own tests.
  ['@ferretry/core-gate', 'daemon/lib/api/admission.ts'],
  ['@ferretry/core-gate', 'daemon/lib/step-up/witness.ts'],
  ['@ferretry/core-gate', 'tests/unit/daemon/support.ts'],
  // Logins' REAL change service and its port: the mark is written the way Logins writes it, by the caller's own act.
  ['@ferretry/plugin-logins', 'daemon/lib/changes/port.ts'],
  ['@ferretry/plugin-logins', 'daemon/lib/changes/service.ts'],
  ['@ferretry/plugin-logins', 'contract/index.ts'],
];

/**
 * Exemption of `context-imports`: that ONE passkey puts the Warden settings AND the login marks of one save into effect exists only
 * where the REAL route, Gate's PRODUCTION admission, Access's REAL step-up service and Logins' REAL change service meet; a stand-in
 * for any of them would prove each half and leave the join open (`tests/integration/one-press-act.test.ts`). Only that named test
 * may import exactly these files.
 */
export function wardenOnePressExemption(edge: ImportEdge): boolean {
  const { fromPkg, toPkg } = edge;
  return (
    edge.fromArea === 'tests' &&
    toPkg !== undefined &&
    fromPkg.name === '@ferretry/plugin-warden' &&
    edge.from === resolve(fromPkg.dir, TEST) &&
    FILES.some(
      ([name, file]) => toPkg.name === name && resolve(dirname(edge.from), edge.specifier) === resolve(toPkg.dir, file),
    )
  );
}

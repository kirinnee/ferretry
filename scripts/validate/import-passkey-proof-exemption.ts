import { dirname, resolve } from 'node:path';
import type { Area, ImportEdge } from '../gen/lib/imports.ts';

/**
 * The import proof must bind Access's passkey ceremony to the real shell client and Accounts' exact-selection import
 * handler. A stand-in cannot prove which selection the client confirms and the service saves. Only this exact test
 * may reach these client components, import components and dummy-value fixtures.
 */
const TEST = 'tests/unit/app/step-up-shell.test.tsx';
const ALLOWED: readonly (readonly [Area, string, string])[] = [
  ['root', '@ferretry/app', 'src/client/daemon-client.ts'],
  ['tests', '@ferretry/app', 'tests/unit/client/fixtures.ts'],
  ['tests', '@ferretry/plugin-accounts', 'tests/unit/daemon/lib.ts'],
  ['tests', '@ferretry/plugin-accounts', 'tests/unit/daemon/support.ts'],
  ['daemon', '@ferretry/plugin-accounts', 'daemon/lib/import/stages.ts'],
  ['daemon', '@ferretry/plugin-accounts', 'daemon/routes/imports.ts'],
];

export function importPasskeyProofExemption(edge: ImportEdge): boolean {
  const { toPkg } = edge;
  if (
    edge.fromArea !== 'tests' ||
    edge.fromPkg.name !== '@ferretry/plugin-access' ||
    edge.from !== resolve(edge.fromPkg.dir, TEST) ||
    toPkg === undefined
  )
    return false;
  const target = resolve(dirname(edge.from), edge.specifier);
  return ALLOWED.some(
    ([area, name, file]) => edge.toArea === area && toPkg.name === name && target === resolve(toPkg.dir, file),
  );
}

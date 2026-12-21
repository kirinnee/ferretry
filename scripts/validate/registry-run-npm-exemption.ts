import { dirname, resolve } from 'node:path';
import type { Area, ImportEdge } from '../gen/lib/imports.ts';

/** The real npm proof needs Vault’s admission, isolated runner and redactor over dummy-value fixtures; a stand-in would repeat Accounts’ own idea of the boundary. Only this exact test may import these exact files. */
const TEST = 'tests/integration/daemon/registry-run-npm.test.ts';
const ALLOWED: readonly (readonly [Area, string, string])[] = [
  ['daemon', '@ferretry/core-vault', 'daemon/lib/secrets/use.ts'],
  ['daemon', '@ferretry/core-vault', 'daemon/lib/secrets/child-environments.ts'],
  ['daemon', '@ferretry/core-vault', 'daemon/lib/secrets/redaction.ts'],
  ['daemon', '@ferretry/core-vault', 'daemon/lib/secrets/vault.ts'],
  ['daemon', '@ferretry/core-vault', 'daemon/adapters/secrets/kernel-secret-child-runner.ts'],
  ['tests', '@ferretry/core-vault', 'tests/unit/daemon/support.ts'],
];

export function registryRunNpmExemption(edge: ImportEdge): boolean {
  const { toPkg } = edge;
  if (
    edge.fromArea !== 'tests' ||
    edge.fromPkg.name !== '@ferretry/plugin-accounts' ||
    edge.from !== resolve(edge.fromPkg.dir, TEST) ||
    toPkg === undefined
  )
    return false;
  const target = resolve(dirname(edge.from), edge.specifier);
  return ALLOWED.some(
    ([area, name, file]) => edge.toArea === area && toPkg.name === name && target === resolve(toPkg.dir, file),
  );
}

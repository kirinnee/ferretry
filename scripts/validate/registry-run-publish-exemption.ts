import { dirname, resolve } from 'node:path';
import type { Area, ImportEdge } from '../gen/lib/imports.ts';

/** The installed publish proof must boot the real daemon and drive its Node/npm binding and transport guard against dummy loopback registries. Only this exact test may import these exact files. */
const TEST = 'tests/integration/daemon/registry-run-installed-publish.test.ts';
const ALLOWED: readonly (readonly [Area, string, string])[] = [
  ['tests', 'fy', 'tests/integration/support/real-daemon.ts'],
];

export function registryRunPublishExemption(edge: ImportEdge): boolean {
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

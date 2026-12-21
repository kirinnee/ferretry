import { dirname, resolve } from 'node:path';
import type { Area, ImportEdge } from '../gen/lib/imports.ts';

/** The installed registry CLI proof must boot the real daemon and drive the real fy child; a fake route cannot prove admission and masking. Only this exact test may import these exact files. */
const TEST = 'tests/integration/daemon/registry-run-installed.test.ts';
const ALLOWED: readonly (readonly [Area, string, string])[] = [
  ['tests', 'fy', 'tests/integration/support/real-daemon.ts'],
];

export function registryRunInstalledExemption(edge: ImportEdge): boolean {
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

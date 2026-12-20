import { dirname, resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/** The boot handoff proof must drive the real core boot job and service/history, rather than FakeFerrets. */
export function wardenBootRecoveryExemption(edge: ImportEdge): boolean {
  if (
    edge.fromArea !== 'tests' ||
    edge.fromPkg.name !== '@ferretry/plugin-warden' ||
    edge.from !== resolve(edge.fromPkg.dir, 'tests/integration/boot-handoff.test.ts') ||
    edge.toPkg?.name !== '@ferretry/core-ferrets'
  )
    return false;
  const target = resolve(dirname(edge.from), edge.specifier);
  return (
    (edge.toArea === 'tests' && target === resolve(edge.toPkg.dir, 'tests/unit/daemon/ferrets/route-fixture.ts')) ||
    (edge.toArea === 'daemon' && target === resolve(edge.toPkg.dir, 'daemon/modules/auto-resume.ts'))
  );
}

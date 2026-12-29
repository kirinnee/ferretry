import { dirname, resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * Whether the id of a message reaches the ACP runner is proved only where Ferrets' REAL door meets the real ACP harness and runner: a stand-in
 * for the door would hand the id on by its own hand. Only that one ACP integration test may reach these two Ferrets files.
 */
const TARGETS: readonly string[] = ['daemon/lib/ferrets/harness-facade.ts', 'daemon/lib/ferrets/stop-first.ts'];

export function acpFerretsDoorExemption(edge: ImportEdge): boolean {
  const { fromPkg, toPkg } = edge;
  return (
    edge.fromArea === 'tests' &&
    fromPkg.name === '@ferretry/plugin-acp' &&
    edge.from === resolve(fromPkg.dir, 'tests/integration/stop-held-through-ferrets.test.ts') &&
    toPkg?.name === '@ferretry/core-ferrets' &&
    TARGETS.some(file => resolve(dirname(edge.from), edge.specifier) === resolve(toPkg.dir, file))
  );
}

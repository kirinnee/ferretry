import { dirname, resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * A transcript line whose id holds a lone surrogate is proved through the REAL Claude translator, the real Tail runtime and the real
 * log writer over SQLite: only the three together show one row, one proof carrying the original key, and a neighbour that goes on.
 * Only that one Claude Code integration test may reach these four Ferrets files; nothing else of Ferrets is opened to it.
 */
const TARGETS: readonly (readonly [area: ImportEdge['toArea'], file: string])[] = [
  ['daemon', 'daemon/lib/tail/runtime.ts'],
  ['daemon', 'daemon/lib/tail-log/writer.ts'],
  ['tests', 'tests/unit/daemon/tail/masking.ts'],
  ['tests', 'tests/unit/daemon/tail-log/support.ts'],
];

export function tailBrokenIdExemption(edge: ImportEdge): boolean {
  if (
    edge.fromArea !== 'tests' ||
    edge.fromPkg.name !== '@ferretry/plugin-claude-code' ||
    edge.from !== resolve(edge.fromPkg.dir, 'tests/integration/tail-broken-id.test.ts') ||
    edge.toPkg?.name !== '@ferretry/core-ferrets'
  )
    return false;
  const target = resolve(dirname(edge.from), edge.specifier);
  const pkg = edge.toPkg;
  return TARGETS.some(([area, file]) => edge.toArea === area && target === resolve(pkg.dir, file));
}

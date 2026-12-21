import { dirname, resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * Exemption of `context-imports`: the merge grant's one integration proof (D18). Who may merge is decided from facts three
 * plugins own (Board's task and topic, Asks' word on the topic, Loops' judge pass), so a stand-in for any of them would prove
 * Git accounts against its own idea of that plugin. Only that named test may import exactly these files.
 */
const TEST = 'tests/integration/daemon/merge-grant-real-stores.test.ts';

const ALLOWED: Readonly<Record<string, readonly string[]>> = {
  '@ferretry/core-asks': [
    'daemon/lib/topics/fields.ts',
    'daemon/lib/topics/service.ts',
    'tests/support/daemon/asks-db-rig.ts',
  ],
  '@ferretry/plugin-board': [
    'daemon/adapters/answer-feed.ts',
    'daemon/adapters/asks.ts',
    'daemon/lib/board/index.ts',
    'daemon/lib/projects/index.ts',
    'daemon/spec-wiring.ts',
    'tests/support/board.ts',
    'tests/support/board-db-rig.ts',
    'tests/unit/work/fixtures.ts',
  ],
  '@ferretry/plugin-loops': [
    'daemon/lib/rounds/adapters.ts',
    'daemon/lib/rounds/judged.ts',
    'tests/support/rounds-facts.ts',
    'tests/support/rounds-rig.ts',
  ],
};

export function mergeGrantStoresExemption(edge: ImportEdge): boolean {
  const { toPkg } = edge;
  if (
    edge.fromArea !== 'tests' ||
    edge.fromPkg.name !== '@ferretry/plugin-git-accounts' ||
    edge.from !== resolve(edge.fromPkg.dir, TEST) ||
    toPkg === undefined
  )
    return false;
  const target = resolve(dirname(edge.from), edge.specifier);
  return ALLOWED[toPkg.name]?.some(file => target === resolve(toPkg.dir, file)) === true;
}

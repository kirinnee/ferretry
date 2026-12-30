import { dirname, resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/** The one test, and the four files of Asks it may import. */
export const STANDING_WAKE_TEST = 'tests/integration/daemon/send-path.test.ts';
export const STANDING_WAKE_FILES: readonly string[] = [
  'daemon/lib/drainer.ts',
  'daemon/lib/store/outbox-tries.ts',
  'daemon/lib/topics/standing-items.ts',
  'tests/support/daemon/asks-db-rig.ts',
];

/**
 * Exemption of `context-imports`: the answer to a question that stood with another ferret's wakes the ferret that gave it up. The Mailbox lets no
 * message of another ferret start a stopped one, so only the row Asks really writes, its real outbox and drainer and the real Mailbox TOGETHER prove
 * that it wakes: over a stand-in for either side a row that starts nobody was green.
 */
export function standingWakeExemption(edge: ImportEdge): boolean {
  const { toPkg } = edge;
  if (edge.fromArea !== 'tests' || edge.fromPkg.name !== '@ferretry/plugin-conversation') return false;
  if (toPkg?.name !== '@ferretry/core-asks' || edge.from !== resolve(edge.fromPkg.dir, STANDING_WAKE_TEST))
    return false;
  const target = resolve(dirname(edge.from), edge.specifier);
  return STANDING_WAKE_FILES.some(file => target === resolve(toPkg.dir, file));
}

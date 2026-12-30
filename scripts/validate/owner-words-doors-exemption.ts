import { resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * Exemption of `context-imports`: ONE Board test walks every door that reads "what the owner said" over the same odd replies (a choice a
 * ferret offered, words about an item, a burst, a file, a sent form), and the doors live in three packages: Board's ledger reader and its
 * `decideAskedBy`, Conversation's real reader of the owner's words, and Asks' real rules source (the rule door). A stand-in for any of them
 * would prove the test against its own idea of the others, which is the way a door gets forgotten.
 *
 * EXACTLY THREE EDGES FOR THAT ONE TEST, each to one named file: Conversation's reader, Asks' rules service and Asks' rules state file.
 */
const DOORS_TEST = 'tests/unit/ask-first/only-the-owners-words.test.ts';

const REACHED: readonly { readonly pkg: string; readonly area: string; readonly file: string }[] = [
  { pkg: '@ferretry/plugin-conversation', area: 'daemon', file: 'daemon/turns/lib/owner-words.ts' },
  { pkg: '@ferretry/core-asks', area: 'daemon', file: 'daemon/lib/rules/service.ts' },
  { pkg: '@ferretry/core-asks', area: 'contract', file: 'contract/rules.ts' },
];

export function ownerWordsDoorsExemption(edge: ImportEdge): boolean {
  if (edge.fromArea !== 'tests' || edge.fromPkg.name !== '@ferretry/plugin-board') return false;
  if (edge.from !== resolve(edge.fromPkg.dir, DOORS_TEST)) return false;
  const toPkg = edge.toPkg;
  if (toPkg === undefined) return false;
  return REACHED.some(
    row =>
      row.pkg === toPkg.name &&
      row.area === edge.toArea &&
      resolve(edge.from, '..', edge.specifier) === resolve(toPkg.dir, row.file),
  );
}

import { resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * Exemption of `context-imports`: the proof that Insights keep an archived ferret's rows runs the REAL Ferrets (its archive path and
 * lineage index) beside the real Usage half in one host, because the seam between them is what Ferrets names as archived and a fake
 * Ferrets would prove Usage against its own idea of that. Usage never imports Ferrets' daemon in production.
 *
 * EXACTLY ONE EDGE PER NAMED TEST: that usage integration test's import of Ferrets' public daemon entry
 * (`@ferretry/core-ferrets/daemon`, the plugin to load). The second test proves that a READ of an archived ferret's transcript
 * (Context, the chat, the commands filler) brings it back to nobody's live list, which only the real Ferrets and the real Conversation
 * can show. Nothing else of Ferrets' daemon and no other file of Usage.
 */
const ARCHIVED_TESTS = [
  'tests/integration/insights-archived.test.ts',
  'tests/integration/archived-reads.test.ts',
  'tests/integration/budget/archive-look.test.ts',
];

export function usageArchivedExemption(edge: ImportEdge): boolean {
  return (
    edge.fromArea === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-usage' &&
    ARCHIVED_TESTS.some(test => edge.from === resolve(edge.fromPkg.dir, test)) &&
    edge.toPkg?.name === '@ferretry/core-ferrets' &&
    edge.toArea === 'daemon' &&
    edge.specifier === '@ferretry/core-ferrets/daemon'
  );
}

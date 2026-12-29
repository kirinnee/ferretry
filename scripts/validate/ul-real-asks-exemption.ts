import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * Exemption of `context-imports`: UL's one integration file raises an item through the REAL Asks and reads, writes and damages its words
 * through the REAL UL, because only the two together prove that a word kept beside an item is served to its page, that a damaged file takes
 * only its own words away, and that with UL off the item is raised all the same. It may reach the daemon halves of Asks and Topics (a topic is made through Topics' route) and nothing else.
 */
export function ulRealAsksExemption(edge: ImportEdge): boolean {
  return (
    edge.fromArea === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-ul' &&
    edge.from.endsWith('packages/plugins/ul/tests/integration/words-on-disk.test.ts') &&
    (edge.toPkg?.name === '@ferretry/core-asks' || edge.toPkg?.name === '@ferretry/plugin-topics') &&
    edge.toArea === 'daemon'
  );
}

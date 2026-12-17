import type { ImportEdge } from '../gen/lib/imports.ts';

/** The two board tests that drive Work search over BOTH real indexed stores (Work wiring E22). */
const SEARCH_TESTS: readonly string[] = [
  'packages/plugins/board/tests/integration/board/work-search-real.test.ts',
  'packages/plugins/board/tests/perf/work/work-search.perf.test.ts',
];

/**
 * Exemption of `context-imports`: the combined Work search proof needs the agenda's real store and the search service over it
 * together with the board's real store, and no package owns both. Exactly those two named board tests may reach Asks (daemon,
 * its test rig) and Conversation (daemon, its test support).
 */
function boardSearchExemption(edge: ImportEdge): boolean {
  return (
    edge.fromArea === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-board' &&
    SEARCH_TESTS.some(path => edge.from.endsWith(path)) &&
    (edge.toPkg?.name === '@ferretry/core-asks' || edge.toPkg?.name === '@ferretry/plugin-conversation') &&
    (edge.toArea === 'daemon' || edge.toArea === 'tests')
  );
}

/**
 * Exemption of `context-imports`: the board scale bench measures what a board read costs in AGENDA reads, so Board's PERF
 * tests boot Asks' real daemon half. Only `@ferretry/plugin-board` tests under `/tests/perf/` may reach `@ferretry/core-asks`'
 * daemon half.
 */
export function boardPerfExemption(edge: ImportEdge): boolean {
  return (
    boardSearchExemption(edge) ||
    (edge.fromArea === 'tests' &&
      edge.fromPkg.name === '@ferretry/plugin-board' &&
      edge.from.includes('/tests/perf/') &&
      edge.toPkg?.name === '@ferretry/core-asks' &&
      edge.toArea === 'daemon')
  );
}

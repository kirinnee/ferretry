import type { ImportEdge } from '../gen/lib/imports.ts';
import { boardDispatchLoopsExemption } from './board-dispatch-loops-exemption.ts';
import { boardFerretDoneExemption } from './board-ferret-done-exemption.ts';

/**
 * The board tests that drive Work search over BOTH real indexed stores (Work wiring E22), and its related check over the real agenda;
 * and the one that drives the split gate over Asks' real topics and agendas (E7b), where the owner's yes is the reply Asks itself records.
 */
const SEARCH_TESTS: readonly string[] = [
  'packages/plugins/board/tests/integration/board/work-search-real.test.ts',
  'packages/plugins/board/tests/perf/work/work-search.perf.test.ts',
  'packages/plugins/board/tests/integration/board/work-search-vault.test.ts',
  'packages/plugins/board/tests/integration/board/work-related-deadline.test.ts',
  'packages/plugins/board/tests/realworld/board/work-related-deadline.test.ts',
  'packages/plugins/board/tests/integration/daemon/topics-real-asks.test.ts',
  // The spec's yes and the topic's word over the REAL Asks (E3' fix 1): the agenda store, the topic services and the answers feed.
  'packages/plugins/board/tests/integration/board/spec-real-asks.test.ts',
  // An open question about a task keeps it out of Done, over the REAL Asks.
  'packages/plugins/board/tests/integration/board/work-ends-real-asks.test.ts',
  // Which item tells the result of a task, over the REAL Asks: it files an item under its ferret and never under a task.
  'packages/plugins/board/tests/integration/board/told-once-real-asks.test.ts',
  // One ferret asks once whether to commit, over the REAL Asks and a real git folder: the question is changed and taken off by the store's own compare.
  'packages/plugins/board/tests/integration/board/one-commit-question.test.ts',
  // The made-up store of Asks and Board that every tidy-up proves "nothing of the owner's is lost" with: it writes Asks through its real routes and service.
  'packages/plugins/board/tests/support/owner-words/store.ts',
];

/**
 * Exemption of `context-imports`: the combined Work search proof needs the agenda's real store and the search service over it
 * together with the board's real store, and no package owns both. Exactly those named board tests may reach Asks (daemon,
 * its test rig) and Conversation (daemon, its test support); the vault one also drives the REAL Vault redaction and its saved
 * secrets (core-vault daemon and its test support) so "a typed value moves nothing" is proved on the real composition.
 */
function boardSearchExemption(edge: ImportEdge): boolean {
  return (
    edge.fromArea === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-board' &&
    SEARCH_TESTS.some(path => edge.from.endsWith(path)) &&
    (edge.toPkg?.name === '@ferretry/core-asks' ||
      edge.toPkg?.name === '@ferretry/plugin-conversation' ||
      edge.toPkg?.name === '@ferretry/core-vault') &&
    (edge.toArea === 'daemon' || edge.toArea === 'tests')
  );
}

/**
 * Exemption of `context-imports`: the board scale bench measures what a board read costs in AGENDA reads, so Board's PERF
 * tests boot Asks' real daemon half. Only `@ferretry/plugin-board` tests under `/tests/perf/` may reach `@ferretry/core-asks`'
 * daemon half. The Work dispatch's one integration test (`boardDispatchLoopsExemption`) is folded in here too, so the checker itself does not grow.
 */
export function boardPerfExemption(edge: ImportEdge): boolean {
  return (
    boardSearchExemption(edge) ||
    boardDispatchLoopsExemption(edge) ||
    boardFerretDoneExemption(edge) ||
    (edge.fromArea === 'tests' &&
      edge.fromPkg.name === '@ferretry/plugin-board' &&
      edge.from.includes('/tests/perf/') &&
      edge.toPkg?.name === '@ferretry/core-asks' &&
      edge.toArea === 'daemon')
  );
}

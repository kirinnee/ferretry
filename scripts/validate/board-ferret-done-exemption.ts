import { resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * Exemption of `context-imports`: the proof that `fy signal done` reaches the Board runs the REAL Ferrets signal route and the
 * real Board half in one host, because the seam between them is the `ferret.done` hook and a fake Ferrets would prove the Board
 * against its own idea of what Ferrets says. Board never imports Ferrets' daemon in production.
 *
 * EXACTLY ONE EDGE from each of the TWO files of that proof (one file was over the 30 s a test file may take): that board integration
 * test's import of Ferrets' public daemon entry (`@ferretry/core-ferrets/daemon`, the plugin to load). Nothing else of Ferrets'
 * daemon, no other file of Board, and nothing of Gate: the Gate fake the half needs
 * to boot is its public `contract/testing` entry, which the ordinary rule already allows.
 */
const FERRET_DONE_TESTS = [
  'tests/integration/daemon/ferret-done.test.ts',
  'tests/integration/daemon/ferret-done-missed.test.ts',
];
const FERRETS_DAEMON_ENTRY = '@ferretry/core-ferrets/daemon';

export function boardFerretDoneExemption(edge: ImportEdge): boolean {
  return (
    edge.fromArea === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-board' &&
    FERRET_DONE_TESTS.some(file => edge.from === resolve(edge.fromPkg.dir, file)) &&
    edge.toPkg?.name === '@ferretry/core-ferrets' &&
    edge.toArea === 'daemon' &&
    edge.specifier === FERRETS_DAEMON_ENTRY
  );
}

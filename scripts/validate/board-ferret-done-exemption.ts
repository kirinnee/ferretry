import { resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * Exemption of `context-imports`: the proof that `fy signal done` reaches the Board runs the REAL Ferrets signal route and the
 * real Board half in one host, because the seam between them is the `ferret.done` hook and a fake Ferrets would prove the Board
 * against its own idea of what Ferrets says. Board never imports Ferrets' daemon in production.
 *
 * The second proof is the same shape: his Start on a task starts a REAL ferret through the Ferrets half (a fake one accepted any
 * name, which is how a title sent as a callsign went unseen).
 *
 * EXACTLY TWO EDGES: those two board integration tests' import of Ferrets' public daemon entry (`@ferretry/core-ferrets/daemon`,
 * the plugin to load). Nothing else of Ferrets' daemon, no other file of Board, and nothing of Gate: the Gate fake the half needs
 * to boot is its public `contract/testing` entry, which the ordinary rule already allows.
 */
const PROOF_TESTS: readonly string[] = [
  'tests/integration/daemon/ferret-done.test.ts',
  'tests/integration/daemon/start-button-title.test.ts',
];
const FERRETS_DAEMON_ENTRY = '@ferretry/core-ferrets/daemon';

export function boardFerretDoneExemption(edge: ImportEdge): boolean {
  return (
    edge.fromArea === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-board' &&
    PROOF_TESTS.some(test => edge.from === resolve(edge.fromPkg.dir, test)) &&
    edge.toPkg?.name === '@ferretry/core-ferrets' &&
    edge.toArea === 'daemon' &&
    edge.specifier === FERRETS_DAEMON_ENTRY
  );
}

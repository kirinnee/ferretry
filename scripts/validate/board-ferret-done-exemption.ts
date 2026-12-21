import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * Exemption of `context-imports`: the proof that `fy signal done` reaches the Board runs the REAL Ferrets signal route and the
 * real Board half in one host, because the seam between them is the `ferret.done` hook and a fake Ferrets would prove the Board
 * against its own idea of what Ferrets says. Board never imports Ferrets' daemon in production; only this one board integration
 * test may reach Ferrets' daemon half, and the Gate and Vault fakes that half needs to boot.
 */
const FERRET_DONE_TEST = 'packages/plugins/board/tests/integration/daemon/ferret-done.test.ts';

export function boardFerretDoneExemption(edge: ImportEdge): boolean {
  return (
    edge.fromArea === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-board' &&
    edge.from.endsWith(FERRET_DONE_TEST) &&
    (edge.toPkg?.name === '@ferretry/core-ferrets' ||
      edge.toPkg?.name === '@ferretry/core-gate' ||
      edge.toPkg?.name === '@ferretry/core-vault') &&
    (edge.toArea === 'daemon' || edge.toArea === 'tests')
  );
}

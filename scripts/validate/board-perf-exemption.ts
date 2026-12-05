import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * Exemption of `context-imports`: the board scale bench measures what a board read costs in AGENDA reads, so Board's PERF
 * tests boot Asks' real daemon half. Only `@ferretry/plugin-board` tests under `/tests/perf/` may reach `@ferretry/core-asks`'
 * daemon half.
 */
export function boardPerfExemption(edge: ImportEdge): boolean {
  return (
    edge.fromArea === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-board' &&
    edge.from.includes('/tests/perf/') &&
    edge.toPkg?.name === '@ferretry/core-asks' &&
    edge.toArea === 'daemon'
  );
}

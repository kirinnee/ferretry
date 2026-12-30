import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * Exemption of `context-imports`: ddd's one integration file beside UL puts the REAL UL and the REAL ddd on one host, because only the two
 * together prove that UL's door `ul.spaces` takes what ddd contributes and that each starts and serves with the other off. It may reach
 * the daemon half of UL and nothing else.
 */
export function dddWithUlExemption(edge: ImportEdge): boolean {
  return (
    edge.fromArea === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-ddd' &&
    edge.from.endsWith('packages/plugins/ddd/tests/integration/daemon/with-ul.test.ts') &&
    edge.toPkg?.name === '@ferretry/plugin-ul' &&
    edge.toArea === 'daemon'
  );
}

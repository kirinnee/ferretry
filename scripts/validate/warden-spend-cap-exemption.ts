import { dirname, resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * Warden's one spend-cap proof composes the REAL Usage daemon half with the real Warden on one host: a login over its hard
 * limit, every ferret stopped with the cap as its reason, one owner notice, each lead told once. A contract fake of Usage could
 * not prove that what Usage publishes is what the Warden hears. Only that named test may import that one file.
 */
export function wardenSpendCapExemption(edge: ImportEdge): boolean {
  return (
    edge.fromArea === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-warden' &&
    edge.from === resolve(edge.fromPkg.dir, 'tests/integration/spend-cap-composed.test.ts') &&
    edge.toPkg?.name === '@ferretry/plugin-usage' &&
    edge.toArea === 'daemon' &&
    resolve(dirname(edge.from), edge.specifier) === resolve(edge.toPkg.dir, 'daemon/index.ts')
  );
}

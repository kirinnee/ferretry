import { resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * Exemption of `context-imports`: the proof that Insights keep an archived ferret's rows runs the REAL Ferrets (its archive path and
 * lineage index) beside the real Usage half in one host, because the seam between them is what Ferrets names as archived and a fake
 * Ferrets would prove Usage against its own idea of that. Usage never imports Ferrets' daemon in production.
 *
 * EXACTLY ONE EDGE: that one usage integration test's import of Ferrets' public daemon entry (`@ferretry/core-ferrets/daemon`, the
 * plugin to load). Nothing else of Ferrets' daemon and no other file of Usage.
 */
const ARCHIVED_TEST = 'tests/integration/insights-archived.test.ts';

export function usageArchivedExemption(edge: ImportEdge): boolean {
  return (
    edge.fromArea === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-usage' &&
    edge.from === resolve(edge.fromPkg.dir, ARCHIVED_TEST) &&
    edge.toPkg?.name === '@ferretry/core-ferrets' &&
    edge.toArea === 'daemon' &&
    edge.specifier === '@ferretry/core-ferrets/daemon'
  );
}

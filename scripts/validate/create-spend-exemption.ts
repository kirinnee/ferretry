import { resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * V-B35 exemption of `context-imports`: named Create regressions use the real Asks adapter, archival fixture and lineage
 * service, and the lifecycle regression drives the core owner routes and CLI with Agenda/Board off.
 */
export function createSpendExemption(edge: ImportEdge): boolean {
  const { fromPkg, toPkg } = edge;
  if (fromPkg.id !== 'create') return false;
  const from = (file: string): boolean => edge.from === resolve(fromPkg.dir, file);
  if (toPkg?.name === 'fy')
    return from('tests/unit/spend-home-removal.test.ts') && /\/cli\/src\/lib\/commands\/ask\.ts$/u.test(edge.specifier);
  if (toPkg?.id !== 'asks') return false;
  return (
    (from('tests/unit/spend-renewal.test.ts') &&
      /\/asks\/(daemon\/adapters\/asks-port|tests\/unit\/daemon\/routes\/support)\.ts$/u.test(edge.specifier)) ||
    (from('tests/unit/spend-subferret.test.ts') &&
      /\/asks\/(daemon\/adapters\/asks-port|daemon\/lib\/agenda\/index|tests\/unit\/daemon\/routes\/support)\.ts$/u.test(
        edge.specifier,
      )) ||
    (from('tests/unit/spend-home-removal.test.ts') &&
      /\/asks\/(daemon\/adapters\/(asks-port|agenda-context)|daemon\/lib\/(agenda\/index|routes\/agenda)|tests\/unit\/daemon\/routes\/support)\.ts$/u.test(
        edge.specifier,
      ))
  );
}

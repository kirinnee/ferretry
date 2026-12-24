import { dirname, resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * Only the real money card on the real item page shows whether its last button can be reached on a phone: the Places scene of
 * Agenda mounts Loops' own ask renderer behind Agenda's own item page. Exactly ONE edge is allowed: that scene fixture to that one
 * renderer file; any other Agenda file, or any other Loops file, stays refused.
 */
export function placesMoneyExemption(edge: ImportEdge): boolean {
  const target = edge.toPkg;
  return (
    target !== undefined &&
    edge.fromArea === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-agenda' &&
    edge.from === resolve(edge.fromPkg.dir, 'tests/integration/app/fixtures/places-scene.tsx') &&
    edge.toArea === 'app' &&
    target.name === '@ferretry/plugin-loops' &&
    resolve(dirname(edge.from), edge.specifier) === resolve(target.dir, 'app/features/ask-cards/renderer.tsx')
  );
}

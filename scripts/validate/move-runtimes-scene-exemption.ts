import { dirname, resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * Exemption of `context-imports`: Runtimes' one Chrome scene draws the REAL Move page of Ferrets with the REAL Runtimes list in its
 * account slot, because only the two together show the list a person reads on that page (its order, its second lines, whether it
 * opens inside the window). It may import exactly the page and the slot's field type and nothing else of Ferrets.
 */
export const MOVE_RUNTIMES_SCENE = 'tests/integration/app/fixtures/move-runtimes-scene.tsx';
export const MOVE_RUNTIMES_SCENE_FILES: readonly string[] = [
  'app/features/move/move-page.tsx',
  'app/features/move/account-slot.tsx',
];

export function moveRuntimesSceneExemption(edge: ImportEdge): boolean {
  const target = edge.toPkg;
  return (
    edge.fromArea === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-runtimes' &&
    edge.from.endsWith(`packages/plugins/runtimes/${MOVE_RUNTIMES_SCENE}`) &&
    target?.name === '@ferretry/core-ferrets' &&
    MOVE_RUNTIMES_SCENE_FILES.some(file => resolve(dirname(edge.from), edge.specifier) === resolve(target.dir, file))
  );
}

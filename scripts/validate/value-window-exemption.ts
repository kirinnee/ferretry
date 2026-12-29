import { dirname, resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

const SCENE = 'tests/realworld/fixtures/value-window-scene.tsx';
const WINDOW = 'app/features/requests/requests-host.tsx';

/**
 * EXACTLY ONE EDGE: the scene that asks Chrome whether the box and its Send are in sight together draws Asks' real Requests window. The height of that window
 * and of its foot is what the answer depends on, so a stand-in would prove nothing.
 */
export const valueWindowExemption = (edge: ImportEdge): boolean =>
  edge.fromArea === 'tests' &&
  edge.fromPkg.name === '@ferretry/core-vault' &&
  edge.from === resolve(edge.fromPkg.dir, SCENE) &&
  edge.toPkg?.name === '@ferretry/core-asks' &&
  resolve(dirname(edge.from), edge.specifier) === resolve(edge.toPkg.dir, WINDOW);

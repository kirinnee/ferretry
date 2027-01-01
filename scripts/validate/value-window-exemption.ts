import { dirname, resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

const SCENES: Readonly<Record<string, string>> = {
  '@ferretry/core-vault': 'tests/realworld/fixtures/value-window-scene.tsx',
  '@ferretry/plugin-worker-access': 'tests/integration/app/fixtures/ask-card-scene.tsx',
};
const WINDOW = 'app/features/requests/requests-host.tsx';

/**
 * EXACTLY TWO EDGES: the scenes that ask Chrome whether a box and its Send, or the time a yes is for, are in sight draw Asks' real Requests window. The
 * height of that window and of its foot is what the answer depends on, so a stand-in would prove nothing.
 */
export const valueWindowExemption = (edge: ImportEdge): boolean => {
  const scene = SCENES[edge.fromPkg.name];
  return (
    scene !== undefined &&
    edge.fromArea === 'tests' &&
    edge.from === resolve(edge.fromPkg.dir, scene) &&
    edge.toPkg?.name === '@ferretry/core-asks' &&
    resolve(dirname(edge.from), edge.specifier) === resolve(edge.toPkg.dir, WINDOW)
  );
};

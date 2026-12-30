import { dirname, resolve } from 'node:path';
import type { Area, ImportEdge } from '../gen/lib/imports.ts';

/** The Warden's settings answer is proved over the real route of a real daemon (one that does not check, with and without an older copy); a fake route cannot prove the word reaches the page. Only this exact test may import this exact file. */
const TEST = 'tests/integration/config-unreadable-route.test.ts';
const ALLOWED: readonly (readonly [Area, string, string])[] = [
  ['tests', 'fy', 'tests/integration/support/real-daemon.ts'],
];

export function wardenSettingsRouteExemption(edge: ImportEdge): boolean {
  const { toPkg } = edge;
  if (
    edge.fromArea !== 'tests' ||
    edge.fromPkg.name !== '@ferretry/plugin-warden' ||
    edge.from !== resolve(edge.fromPkg.dir, TEST) ||
    toPkg === undefined
  )
    return false;
  const target = resolve(dirname(edge.from), edge.specifier);
  return ALLOWED.some(
    ([area, name, file]) => edge.toArea === area && toPkg.name === name && target === resolve(toPkg.dir, file),
  );
}

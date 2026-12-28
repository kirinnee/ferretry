import { dirname, resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * Exemption of `context-imports`: a daemon a test starts must have the engine options `fy` starts every real one with, because
 * without them it needs far less memory and stands still for a shorter time, so what is measured on it is not a real daemon's.
 * The options have one place, the CLI's `runtime-tuning.ts`; a second copy in the test could go its own way unseen.
 *
 * EXACTLY ONE EDGE: the walks' compiled daemon (`tests/realworld/bad-network/compiled-daemon.ts` of the app) imports that file.
 */
const STARTER = 'tests/realworld/bad-network/compiled-daemon.ts';
const OPTIONS = 'src/lib/daemon/runtime-tuning.ts';

export function daemonOptionsExemption(edge: ImportEdge): boolean {
  const { toPkg } = edge;
  return (
    edge.fromArea === 'tests' &&
    edge.fromPkg.name === '@ferretry/app' &&
    edge.from === resolve(edge.fromPkg.dir, STARTER) &&
    toPkg?.name === 'fy' &&
    resolve(dirname(edge.from), edge.specifier) === resolve(toPkg.dir, OPTIONS)
  );
}

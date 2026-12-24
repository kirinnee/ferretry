import { resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * Exemption of `context-imports`: the proof that Ferrets' start line and Loops' money service work together runs the REAL Ferrets
 * daemon half and the real Loops half in one host, because the seam between them is the `loop.start` door and a fake of either would
 * prove one half against its own idea of the other. Loops never imports Ferrets' daemon in production.
 *
 * EXACTLY ONE EDGE: the one Loops test support file that mounts them imports Ferrets' public daemon entry
 * (`@ferretry/core-ferrets/daemon`, the plugin to load). Nothing else of Ferrets' daemon, no other file of Loops, and nothing of Gate.
 */
const MOUNT_FILE = 'tests/support/line-mounted.ts';
const FERRETS_DAEMON_ENTRY = '@ferretry/core-ferrets/daemon';

export function loopsLineExemption(edge: ImportEdge): boolean {
  return (
    edge.fromArea === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-loops' &&
    edge.from === resolve(edge.fromPkg.dir, MOUNT_FILE) &&
    edge.toPkg?.name === '@ferretry/core-ferrets' &&
    edge.toArea === 'daemon' &&
    edge.specifier === FERRETS_DAEMON_ENTRY
  );
}

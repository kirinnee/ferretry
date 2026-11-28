import { dirname, resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/** The only Kernel test that may reach exactly these four files, by path; no glob. */
const SIT = 'tests/sit/copilot-delivery.sit.test.ts';
const FILES: readonly (readonly [string, string])[] = [
  ['@ferretry/plugin-terminals', 'daemon/adapters/tmux/pane-delivery.ts'],
  ['@ferretry/plugin-terminals', 'daemon/lib/tmux/controller.ts'],
  ['@ferretry/plugin-terminals', 'tests/integration/daemon/support/fake-tmux-server.ts'],
  ['@ferretry/plugin-copilot', 'daemon/lib/screen.ts'],
];

/**
 * ELEVENTH EXEMPTION of `context-imports`: whether the Copilot screen reader's composer is the one the production tmux
 * delivery can fill and submit exists only where the REAL reader meets the REAL controller and pane delivery over a
 * modelled pane (a stand-in reader proved the delivery, never Copilot's own frames). Only the Kernel's one named SIT
 * may import exactly these four files.
 */
export function copilotDeliveryExemption(edge: ImportEdge): boolean {
  const { fromPkg, toPkg } = edge;
  return (
    edge.fromArea === 'tests' &&
    toPkg !== undefined &&
    fromPkg.id === 'kernel' &&
    edge.from.slice(fromPkg.dir.length + 1) === SIT &&
    FILES.some(
      ([name, file]) => toPkg.name === name && resolve(dirname(edge.from), edge.specifier) === resolve(toPkg.dir, file),
    )
  );
}

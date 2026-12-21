import { dirname, resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/** The one Terminals test that may reach exactly these three files, by path; no glob. */
const TEST = 'tests/integration/daemon/tmux/model-switch-owner-path.test.ts';
const FILES: readonly (readonly [string, string])[] = [
  ['@ferretry/core-ferrets', 'daemon/lib/session/runtime-control/ferret-control.ts'],
  ['@ferretry/core-ferrets', 'tests/unit/daemon/session/runtime-control/support.ts'],
  ['@ferretry/plugin-claude-code', 'daemon/lib/harness/runtime-switch.ts'],
];

/**
 * Exemption of `context-imports`: whether a composer's model change reaches Claude Code and is REPORTED DONE once the
 * "Switch model?" confirm is answered exists only where the REAL runtime control (Ferrets), the REAL Claude switch
 * (Claude Code) and the REAL tmux runner and delivery (Terminals) meet over a modelled pane — a stand-in for any one of them
 * proved each half and still reported failure after the daemon had answered Yes. Only Terminals' one named integration test
 * may import exactly these three files.
 */
export function modelSwitchOwnerPathExemption(edge: ImportEdge): boolean {
  const { fromPkg, toPkg } = edge;
  return (
    edge.fromArea === 'tests' &&
    toPkg !== undefined &&
    fromPkg.name === '@ferretry/plugin-terminals' &&
    edge.from.slice(fromPkg.dir.length + 1) === TEST &&
    FILES.some(
      ([name, file]) => toPkg.name === name && resolve(dirname(edge.from), edge.specifier) === resolve(toPkg.dir, file),
    )
  );
}

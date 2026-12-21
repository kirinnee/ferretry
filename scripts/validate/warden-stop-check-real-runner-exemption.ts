import { dirname, resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * The stop check's last look is only proved by the REAL pieces together: Ferrets' own `endSurvivor`, Terminals' real tmux runner
 * (its ownership proof, process preparation and first destructive command) and the real pane look (the Console lease and the
 * tmux clients), under the real Warden subsystem over a scripted tmux. A fake of any of the three cannot tell a viewer read
 * before the runner's own I/O from one read right before its kill. Only this one named integration test may import exactly
 * these three files.
 */
const TARGETS: readonly (readonly [string, string])[] = [
  ['@ferretry/core-ferrets', 'daemon/lib/ferrets/survivor-stop.ts'],
  ['@ferretry/plugin-terminals', 'daemon/adapters/tmux/tmux-runner.ts'],
  ['@ferretry/plugin-terminals', 'daemon/lib/session/pane-look.ts'],
];

export function wardenStopCheckRealRunnerExemption(edge: ImportEdge): boolean {
  if (
    edge.fromArea !== 'tests' ||
    edge.fromPkg.name !== '@ferretry/plugin-warden' ||
    edge.from !== resolve(edge.fromPkg.dir, 'tests/integration/stop-check-real-runner.test.ts') ||
    edge.toPkg === undefined
  )
    return false;
  const toPkg = edge.toPkg;
  const target = resolve(dirname(edge.from), edge.specifier);
  return TARGETS.some(([name, file]) => toPkg.name === name && target === resolve(toPkg.dir, file));
}

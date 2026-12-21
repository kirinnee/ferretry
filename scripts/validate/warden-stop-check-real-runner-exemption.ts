import { dirname, resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * The stop check only DETECTS a pane a finished stop left alive, and it is only proved by the REAL pieces together: Ferrets'
 * own read-only pane look (`launch-pane-look.ts`: the ownership-checked `alive` and the runner's proof of absence) and
 * Terminals' real tmux runner, under the real Warden subsystem over a scripted tmux. A fake of either cannot tell an
 * unreadable tmux from a pane proved gone, nor prove that no command that ends a pane is ever sent. Only this one named
 * integration test may import exactly these two files.
 */
const TARGETS: readonly (readonly [string, string])[] = [
  ['@ferretry/core-ferrets', 'daemon/lib/ferrets/launch-pane-look.ts'],
  ['@ferretry/plugin-terminals', 'daemon/adapters/tmux/tmux-runner.ts'],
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

import { dirname, resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * The stop check only DETECTS a pane a finished stop left alive, and it is only proved by the REAL pieces together: Ferrets'
 * own read-only pane look (`launch-pane-look.ts`: the ownership-checked `alive` and the runner's proof of absence) and
 * Terminals' real tmux runner, under the real Warden subsystem over a scripted tmux. A fake of either cannot tell an
 * unreadable tmux from a pane proved gone, nor prove that no command that ends a pane is ever sent. Only the named test files
 * below may import exactly the files named for them:
 *
 * - Warden's integration test: the look and the tmux runner;
 * - ACP's unit test `pane-look-never-reaps`: the look over a FRESH real ACP runner (whose `gone()` reaps), proving a read never
 *   signals or deletes anything of another ferret.
 */
const LOOK = ['@ferretry/core-ferrets', 'daemon/lib/ferrets/launch-pane-look.ts'] as const;
const ROWS: readonly {
  readonly pkg: string;
  readonly test: string;
  readonly targets: readonly (readonly [string, string])[];
}[] = [
  {
    pkg: '@ferretry/plugin-warden',
    test: 'tests/integration/stop-check-real-runner.test.ts',
    targets: [LOOK, ['@ferretry/plugin-terminals', 'daemon/adapters/tmux/tmux-runner.ts']],
  },
  { pkg: '@ferretry/plugin-acp', test: 'tests/unit/pane-look-never-reaps.test.ts', targets: [LOOK] },
];

export function wardenStopCheckRealRunnerExemption(edge: ImportEdge): boolean {
  if (edge.fromArea !== 'tests' || edge.toPkg === undefined) return false;
  const toPkg = edge.toPkg;
  const target = resolve(dirname(edge.from), edge.specifier);
  return ROWS.some(
    row =>
      edge.fromPkg.name === row.pkg &&
      edge.from === resolve(edge.fromPkg.dir, row.test) &&
      row.targets.some(([name, file]) => toPkg.name === name && target === resolve(toPkg.dir, file)),
  );
}

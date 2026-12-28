import { dirname, resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * Exemption of `context-imports`: the Work merge and round proofs over the REAL stores. Who may merge, what a merge waits on and
 * what a judged round does to its task are decided from facts several plugins own (Board's task, topic, waits and round outcome,
 * Asks' word on the topic, Loops' judge pass, Pulls' merge order), so a stand-in for any of them would prove the test's own
 * package against its own idea of that plugin. Only the named tests may import exactly these files, each its own list.
 */
type Allowed = Readonly<Record<string, readonly string[]>>;

const BOARD_FACTS = ['tests/support/board.ts', 'tests/support/work.ts', 'tests/unit/work/fixtures.ts'] as const;
const LOOPS_JUDGE = [
  'daemon/lib/rounds/adapters.ts',
  'daemon/lib/rounds/judged.ts',
  'tests/support/rounds-facts.ts',
  'tests/support/rounds-rig.ts',
] as const;

/** `<package name>` → `<test path inside it>` → the files of other packages it may import. */
const TESTS: Readonly<Record<string, Readonly<Record<string, Allowed>>>> = {
  '@ferretry/plugin-git-accounts': {
    // The merge grant (D18) over the real Board, Asks and Loops stores; a judged pass moves the task through Board's round outcome.
    'tests/integration/daemon/merge-grant-real-stores.test.ts': {
      '@ferretry/core-asks': [
        'daemon/lib/topics/fields.ts',
        'daemon/lib/topics/service.ts',
        'tests/support/daemon/asks-db-rig.ts',
      ],
      '@ferretry/plugin-board': [
        'daemon/adapters/answer-feed.ts',
        'daemon/adapters/asks.ts',
        'daemon/lib/board/index.ts',
        'daemon/lib/projects/index.ts',
        'daemon/lib/work/round-outcome-service.ts',
        'daemon/spec-wiring.ts',
        'tests/support/board-db-rig.ts',
        ...BOARD_FACTS,
      ],
      '@ferretry/plugin-loops': LOOPS_JUDGE,
    },
    // A merge refused while Board's waits hold it, read through Pulls' real merge order over the real Board service.
    'tests/integration/daemon/merge-waits-real-board.test.ts': {
      '@ferretry/plugin-board': ['daemon/lib/board/service.ts', 'tests/support/board.ts'],
      '@ferretry/plugin-pulls': ['daemon/features/merge/order.ts'],
    },
    // The judged-pass proof of the merge grant: the real Loops judge over Board's task facts.
    'tests/unit/merge-grant-judged-proof.test.ts': {
      '@ferretry/plugin-board': BOARD_FACTS,
      '@ferretry/plugin-loops': LOOPS_JUDGE,
    },
  },
  '@ferretry/plugin-topics': {
    // The Topics switch holds back a topic's word on merging: asked by the real Asks through the kernel's own hook table, whose missing line a
    // stand-in had hidden (off refused nothing). Asks' daemon half alone.
    'tests/unit/topics-mode-real-asks.test.ts': { '@ferretry/core-asks': ['daemon/index.ts'] },
  },
  '@ferretry/plugin-loops': {
    // A round's outcome (passed, tripped) lands on a real Board task.
    'tests/unit/rounds-board-outcome.test.ts': { '@ferretry/plugin-board': BOARD_FACTS },
    // The Ask to merged lane replay, checked at every step against the lane Board's own writers store.
    'tests/unit/ask-to-merged-history.test.ts': {
      '@ferretry/plugin-board': [...BOARD_FACTS, 'daemon/lib/work/plan-writes.ts'],
    },
  },
};

/**
 * Loops is ONE thing with two switches: the plugin `loops` holds the rows, the runner and the watches, and the plugin `rounds` is the door to
 * the loops half (its verbs, its panels, its manifest). A proof over both imports the real other half; a stand-in for it would prove nothing.
 */
const LOOPS_AND_ROUNDS: ReadonlySet<string> = new Set(['@ferretry/plugin-loops', '@ferretry/plugin-rounds']);

export function mergeGrantStoresExemption(edge: ImportEdge): boolean {
  const { toPkg } = edge;
  if (edge.fromArea !== 'tests' || toPkg === undefined) return false;
  if (LOOPS_AND_ROUNDS.has(edge.fromPkg.name) && LOOPS_AND_ROUNDS.has(toPkg.name)) return true;
  const tests = TESTS[edge.fromPkg.name] ?? {};
  const test = Object.keys(tests).find(path => edge.from === resolve(edge.fromPkg.dir, path));
  if (test === undefined) return false;
  const target = resolve(dirname(edge.from), edge.specifier);
  return tests[test]?.[toPkg.name]?.some(file => target === resolve(toPkg.dir, file)) === true;
}

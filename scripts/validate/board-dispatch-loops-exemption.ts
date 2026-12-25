import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * Exemption of `context-imports`: the Work dispatch's one integration proof (E6 round 5) runs the board's REAL store and
 * planner against Loops' REAL work-dispatch taker and round runner, because the pause/resume rule is only true across both:
 * a fake taker would prove the board against its own idea of Loops. It is a test of LOOPS, which works on tasks and so knows the Board;
 * the Board never names Loops (`plugins-apart`). Only this one integration test may reach the Board's daemon half and its test rig.
 */
const DISPATCH_LOOPS_TEST = 'packages/plugins/loops/tests/integration/work-dispatch-loops.test.ts';

export function boardDispatchLoopsExemption(edge: ImportEdge): boolean {
  return (
    edge.fromArea === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-loops' &&
    edge.from.endsWith(DISPATCH_LOOPS_TEST) &&
    edge.toPkg?.name === '@ferretry/plugin-board' &&
    (edge.toArea === 'daemon' || edge.toArea === 'tests')
  );
}

import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * Exemption of `context-imports`: the Work dispatch's one integration proof (E6 round 5) runs the board's REAL store and
 * planner against Loops' REAL work-dispatch taker and round runner, because the pause/resume rule is only true across both:
 * a fake taker would prove the board against its own idea of Loops. Board never imports Loops in production (the hooks
 * `board.work-dispatch` and `board.round-roles` are the seam); only this one board integration test may reach Loops' daemon
 * half and its test rig.
 */
const DISPATCH_LOOPS_TEST = 'packages/plugins/board/tests/integration/board/work-dispatch-loops.test.ts';

export function boardDispatchLoopsExemption(edge: ImportEdge): boolean {
  return (
    edge.fromArea === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-board' &&
    edge.from.endsWith(DISPATCH_LOOPS_TEST) &&
    edge.toPkg?.name === '@ferretry/plugin-loops' &&
    (edge.toArea === 'daemon' || edge.toArea === 'tests')
  );
}

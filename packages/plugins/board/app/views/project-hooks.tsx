/**
 * WHAT BOARD GIVES A PROJECT'S PAGE (Projects' `projects.needs-asks` hook, given by name): the count of tasks waiting on the
 * owner for the "needs you" strip. It reads the one runtime the board's screens share, so a task that moves is seen here
 * without another read.
 */

import { useEffect, useMemo } from 'react';
import { type BoardMachine, useBoard } from '../hooks/use-board.ts';
import { NO_BOARD_FILTERS } from '../lib/board-model.ts';
import { THIS_MACHINE } from '../lib/machine.ts';
import { taskPagePath } from '../lib/paths.ts';
import type { BoardRuntime } from './runtime.ts';

const MACHINES: readonly BoardMachine[] = [{ connection: THIS_MACHINE, name: THIS_MACHINE.daemonId }];

interface ProjectProps {
  readonly project: string;
  readonly daemon: string;
}

/** The lane category where the owner acts (the board's "to test" lane): a task there waits on the owner. */
const OWNER_CATEGORY = 'verify';

/**
 * The tasks of this project waiting on the owner. A source draws nothing and reports as the board changes: how many, and
 * where a tap goes (the task itself when there is one, else the project's board).
 */
const needsAsks = (runtime: BoardRuntime) =>
  function NeedsAsks({
    project,
    daemon,
    report,
  }: ProjectProps & { readonly report: (need: { readonly count: number; readonly to: string } | null) => void }) {
    const filters = useMemo(() => ({ ...NO_BOARD_FILTERS, project: project as never }), [project]);
    const { model } = useBoard(runtime.store, MACHINES, filters);
    const waiting = model.groups
      .filter(group => group.projectId === project)
      .flatMap(group => group.lanes.filter(lane => lane.category === OWNER_CATEGORY));
    const count = waiting.reduce((sum, lane) => sum + lane.total, 0);
    const only = count === 1 ? waiting.flatMap(lane => lane.cards).at(0)?.task.id : undefined;
    const to =
      only === undefined
        ? `/d/${encodeURIComponent(daemon)}/board/${encodeURIComponent(project)}?lane=${encodeURIComponent(waiting.at(0)?.id ?? '')}`
        : taskPagePath(only, daemon);
    useEffect(() => {
      report(count === 0 ? null : { count, to });
    }, [report, count, to]);
    return null;
  };

/** The value this half gives Projects, over one daemon's runtime. */
export const projectHooks = (runtime: BoardRuntime) => ({ needsAsks: { source: needsAsks(runtime) } });

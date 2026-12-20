/**
 * WHAT BOARD GIVES A PROJECT'S PAGE (Projects' `projects.board` and `projects.needs-asks` hooks, given by name): the
 * project's own board as the Board tab, and the count of tasks waiting on the owner for the "needs you" strip. Both read
 * the one runtime the board's screens share, so a task that moves is seen here without another read.
 */

import { useLayoutMode } from '@ferretry/app/ui';
import { type ReactElement, useEffect, useMemo, useState } from 'react';
import { type BoardMachine, useBoard } from '../hooks/use-board.ts';
import { NO_BOARD_FILTERS } from '../lib/board-model.ts';
import { THIS_MACHINE } from '../lib/machine.ts';
import { navigateTo } from '../lib/navigate.ts';
import { taskPagePath } from '../lib/paths.ts';
import { BoardPage } from './board-page.tsx';
import type { BoardRuntime, FerretRow } from './runtime.ts';

const MACHINES: readonly BoardMachine[] = [{ connection: THIS_MACHINE, name: THIS_MACHINE.daemonId }];

interface ProjectProps {
  readonly project: string;
  readonly daemon: string;
}

/** The ferrets' callsigns, read once. */
const useCallsigns = (runtime: BoardRuntime): ReadonlyMap<string, string> => {
  const [rows, setRows] = useState<readonly FerretRow[]>([]);
  useEffect(() => {
    let live = true;
    void runtime.ferrets().then(found => {
      if (live) setRows(found);
    });
    return () => {
      live = false;
    };
  }, [runtime]);
  return useMemo(() => new Map(rows.map(row => [row.id, row.name] as const)), [rows]);
};

/**
 * The Board tab: the board page narrowed to this project. Its filters live in this component, not in the address bar,
 * because the project page's address already says which tab is open and the board must not rewrite it.
 */
const projectBoard = (runtime: BoardRuntime) =>
  function ProjectBoard({ project }: ProjectProps): ReactElement {
    const [search, setSearch] = useState(`project=${encodeURIComponent(project)}`);
    const phone = useLayoutMode() === 'drawer';
    const callsigns = useCallsigns(runtime);
    // Another project (same-daemon navigation reuses this tree): start from its own board again.
    useEffect(() => {
      setSearch(`project=${encodeURIComponent(project)}`);
    }, [project]);
    return (
      <BoardPage
        callsigns={callsigns}
        machines={MACHINES}
        onNavigate={navigateTo}
        onSearch={setSearch}
        phone={phone}
        search={search}
        store={runtime.store}
      />
    );
  };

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

/** The two values this half gives Projects, over one daemon's runtime. */
export const projectHooks = (runtime: BoardRuntime) => ({
  board: { title: 'Board', panel: projectBoard(runtime) },
  needsAsks: { source: needsAsks(runtime) },
});

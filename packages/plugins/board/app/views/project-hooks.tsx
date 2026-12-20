/**
 * WHAT BOARD GIVES A PROJECT'S PAGE (Projects' `projects.board` and `projects.needs-asks` hooks, given by name): the
 * project's own board as the Board tab, and what waits on the owner in this
 * project, for the "needs you" strip. That is the tasks in the to-test lane (the one runtime the board's screens share, so a
 * task that moves is seen here without another read) plus the owner's open asks of this project's ferrets that no such task
 * already stands for (read from the Agenda's own list, so an ask counts once). The source says which of four it is: ready (a
 * count, zero included), failed (beside what it last knew), hidden or loading.
 */

import { useScreenHref } from '@ferretry/app';
import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import { useLayoutMode } from '@ferretry/app/ui';
import { type ReactElement, useEffect, useMemo, useRef, useState } from 'react';
import type { BoardProjectId } from '../../contract/index.ts';
import { type BoardMachine, useBoard } from '../hooks/use-board.ts';
import { NO_BOARD_FILTERS } from '../lib/board-model.ts';
import { THIS_MACHINE } from '../lib/machine.ts';
import { navigateTo } from '../lib/navigate.ts';
import { taskPagePath } from '../lib/paths.ts';
import { BoardPage } from './board-page.tsx';
import {
  boardNeed,
  type BoardNeed,
  type OwnerAsk,
  ownerAsksOf,
  type Part,
  projectFerretIds,
  standingFor,
  type WaitingTasks,
  withoutStanding,
} from '../lib/project-needs.ts';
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
 * The Board tab: the board page PINNED to this project. Its query names the route's project from the first render (not
 * after an effect), the project picker and every control that would widen it are not drawn, and its filters live in this
 * component, not in the address bar, because the project page's address already says which tab is open.
 */
const projectBoard = (runtime: BoardRuntime) =>
  function ProjectBoard({ project }: ProjectProps): ReactElement {
    const [search, setSearch] = useState('');
    const phone = useLayoutMode() === 'drawer';
    const callsigns = useCallsigns(runtime);
    return (
      <BoardPage
        callsigns={callsigns}
        machines={MACHINES}
        onNavigate={navigateTo}
        onSearch={setSearch}
        phone={phone}
        pinProject={project as BoardProjectId}
        search={search}
        store={runtime.store}
      />
    );
  };

/** The lane category where the owner acts (the board's "to test" lane): a task there waits on the owner. */
const OWNER_CATEGORY = 'verify';

const failedWith = (cause: unknown): number | undefined =>
  typeof cause === 'object' && cause !== null && 'status' in cause && typeof cause.status === 'number'
    ? cause.status
    : undefined;

/** The owner's open asks of this project's ferrets: the project's ferrets from the roster, then each one's own agenda. */
const readOwnerAsks = async (runtime: BoardRuntime, project: string): Promise<readonly OwnerAsk[]> => {
  const roster = await runtime.client.call<unknown>('GET /v1/ferrets', { quiet: true });
  const lists = await Promise.all(
    [...projectFerretIds(roster, project)].map(async ferret =>
      ownerAsksOf(
        ferret,
        await runtime.client.call<unknown>('GET /v1/ferrets/:ferretId/agenda', {
          params: { ferretId: ferret },
          quiet: true,
        }),
      ),
    ),
  );
  return lists.flat();
};

/**
 * The owner's open asks of this project's ferrets, kept live (re-read when the machine's asks change). `off` when this
 * device may not read them or the Agenda is not there: the count is then the tasks alone, which is not a failure.
 */
function useOwnerAsks(runtime: BoardRuntime, project: string): Part<readonly OwnerAsk[]> {
  const [part, setPart] = useState<Part<readonly OwnerAsk[]>>({ status: 'loading' });
  const [round, setRound] = useState(0);
  const lastRef = useRef<readonly OwnerAsk[] | undefined>(undefined);
  useEffect(() => {
    void round;
    let alive = true;
    void readOwnerAsks(runtime, project).then(
      extra => {
        if (!alive) return;
        lastRef.current = extra;
        setPart({ status: 'ready', value: extra });
      },
      (cause: unknown) => {
        if (!alive) return;
        const status = failedWith(cause);
        setPart(
          status === 403 || status === 404
            ? { status: 'off' }
            : { status: 'failed', ...(lastRef.current === undefined ? {} : { last: lastRef.current }) },
        );
      },
    );
    return () => {
      alive = false;
    };
  }, [runtime, project, round]);
  useEffect(() => runtime.client.subscribe?.(AsksChangedV2, () => setRound(value => value + 1)), [runtime]);
  return part;
}

/**
 * What waits on the owner in this project. A source draws nothing and reports as the board and the Agenda change: how many,
 * and where a tap goes (the one task or ask itself, else the list that holds them).
 */
const needsAsks = (runtime: BoardRuntime) =>
  function NeedsAsks({ project, daemon, report }: ProjectProps & { readonly report: (reading: BoardNeed) => void }) {
    const filters = useMemo(() => ({ ...NO_BOARD_FILTERS, project: project as never }), [project]);
    const { model, status, machines } = useBoard(runtime.store, MACHINES, filters);
    const hrefOf = useScreenHref();
    const owner = useOwnerAsks(runtime, project);
    const waiting = model.groups
      .filter(group => group.projectId === project)
      .flatMap(group => group.lanes.filter(lane => lane.category === OWNER_CATEGORY));
    const total = waiting.reduce((sum, lane) => sum + lane.total, 0);
    const first = waiting.flatMap(lane => lane.cards).at(0)?.task.id;
    // The asks the waiting tasks stand for, as one string so a re-draw with the same tasks changes nothing downstream.
    const standingKey = [...standingFor(waiting.flatMap(lane => lane.cards.map(card => card.task)))].sort().join('|');
    const error = machines[0]?.error ?? null;
    const laneId = waiting.at(0)?.id ?? '';
    const lastTasks = useRef<WaitingTasks | undefined>(undefined);
    const agenda = hrefOf(daemon, 'agenda', 'agenda') ?? '';
    const told = useMemo(() => {
      const value: WaitingTasks = { total, first };
      const tasks: Part<WaitingTasks> = (() => {
        if (status === 'ready' && error === null) {
          lastTasks.current = value;
          return { status: 'ready', value };
        }
        if (status === 'ready') return { status: 'failed', last: value };
        if (status === 'error')
          return { status: 'failed', ...(lastTasks.current === undefined ? {} : { last: lastTasks.current }) };
        return { status: 'loading' };
      })();
      const standing = new Set(standingKey === '' ? [] : standingKey.split('|'));
      const lane = `/d/${encodeURIComponent(daemon)}/board/${encodeURIComponent(project)}?lane=${encodeURIComponent(laneId)}`;
      const extra: Part<readonly OwnerAsk[]> =
        owner.status === 'ready' ? { status: 'ready', value: withoutStanding(owner.value, standing) } : owner;
      return boardNeed(tasks, extra, {
        task: id => taskPagePath(id, daemon),
        ask: ask => hrefOf(daemon, 'agenda', 'agenda-ask', { ferret: ask.ferret, ask: ask.id }) ?? (agenda || lane),
        agenda: agenda || lane,
        lane,
      });
    }, [status, error, total, first, standingKey, owner, laneId, agenda, hrefOf, daemon, project]);
    useEffect(() => {
      report(told);
    }, [report, told]);
    return null;
  };

/** The two values this half gives Projects, over one daemon's runtime. */
export const projectHooks = (runtime: BoardRuntime) => ({
  board: { title: 'Board', panel: projectBoard(runtime) },
  needsAsks: { source: needsAsks(runtime) },
});

/**
 * WHAT BOARD GIVES A PROJECT'S PAGE (Projects' `projects.board` and `projects.needs-asks` hooks, given by name): the
 * project's own board as the Board tab, and what waits on the owner in this project, for the "needs you" strip.
 *
 * The strip's number is the DAEMON's (`GET /v1/board/projects/:projectId/needs`): the tasks in the to-test lanes plus the owner's
 * open asks of this project's ferrets that no such task stands for, counted over every task and ask, never a page. This
 * half makes that one call and shows the answer; it reads no roster and no agenda. It reads again, debounced, when the board
 * or the asks change. The source says which of four it is: ready (a count, zero included), failed (beside what it last knew),
 * hidden (the daemon refused this device the read) or loading.
 */
import { usePluginOffered, useScreenHref } from '@ferretry/app';
import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import { useLayoutMode } from '@ferretry/app/ui';
import { type ReactElement, useEffect, useMemo, useRef, useState } from 'react';
import { BoardChanged, type BoardProjectId, type ProjectNeeds, ProjectNeedsSchema } from '../../contract/index.ts';
import type { BoardMachine } from '../hooks/use-board.ts';
import { THIS_MACHINE } from '../lib/machine.ts';
import { navigateTo } from '../lib/navigate.ts';
import { taskPagePath } from '../lib/paths.ts';
import { BoardPage } from './board-page.tsx';
import { type BoardNeed, boardNeed, type NeedsAnswer } from '../lib/project-needs.ts';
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

/** The board and the asks change in bursts (a move, an answer, a re-ask): one read for the burst, not one for each. */
export const NEEDS_DEBOUNCE_MS = 300;

const failedWith = (cause: unknown): number | undefined =>
  typeof cause === 'object' && cause !== null && 'status' in cause && typeof cause.status === 'number'
    ? cause.status
    : undefined;

/**
 * The daemon's count for one project, kept live. A refusal (403) is its own answer and drops what was known; any other failure
 * keeps the last good answer and says it could not check.
 */
function useProjectNeeds(runtime: BoardRuntime, project: string): NeedsAnswer {
  const [answer, setAnswer] = useState<NeedsAnswer>({ status: 'loading' });
  useEffect(() => {
    let alive = true;
    let last: ProjectNeeds | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let latest = 0;
    const read = (): void => {
      latest += 1;
      const mine = latest;
      void runtime.client
        .call<unknown>('GET /v1/board/projects/:projectId/needs', { params: { projectId: project }, quiet: true })
        .then(
          raw => {
            if (!alive || mine !== latest) return;
            const parsed = ProjectNeedsSchema.safeParse(raw);
            if (!parsed.success) {
              setAnswer({ status: 'failed', ...(last === undefined ? {} : { last }) });
              return;
            }
            last = parsed.data;
            setAnswer({ status: 'ready', needs: parsed.data });
          },
          (cause: unknown) => {
            if (!alive || mine !== latest) return;
            if (failedWith(cause) === 403) {
              last = undefined;
              setAnswer({ status: 'refused' });
              return;
            }
            setAnswer({ status: 'failed', ...(last === undefined ? {} : { last }) });
          },
        );
    };
    const soon = (): void => {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(read, NEEDS_DEBOUNCE_MS);
    };
    read();
    const cancels = [runtime.client.subscribe?.(BoardChanged, soon), runtime.client.subscribe?.(AsksChangedV2, soon)];
    return () => {
      alive = false;
      if (timer !== undefined) clearTimeout(timer);
      for (const cancel of cancels) cancel?.();
    };
  }, [runtime, project]);
  return answer;
}

/**
 * What waits on the owner in this project. A source draws nothing and reports plain values, as the daemon's count changes:
 * how many, and where a tap goes (the one task or ask itself, else the list that holds them).
 */
const needsAsks = (runtime: BoardRuntime) =>
  function NeedsAsks({ project, daemon, report }: ProjectProps & { readonly report: (reading: BoardNeed) => void }) {
    // The shell hands a NEW function on every draw: it is read through a ref and is never a dependency of what is reported.
    const hrefOf = useScreenHref();
    // The Agenda screen is where asks open: a machine that does not offer it (off, or missing) counts the tasks alone.
    const agendaOffered = usePluginOffered(daemon, 'agenda');
    const hrefRef = useRef(hrefOf);
    hrefRef.current = hrefOf;
    const answer = useProjectNeeds(runtime, project);
    const told = useMemo(() => {
      const href = hrefRef.current;
      const agenda = agendaOffered ? href(daemon, 'agenda', 'agenda') : undefined;
      const lane = (id: string | undefined): string =>
        `/d/${encodeURIComponent(daemon)}/board/${encodeURIComponent(project)}${id === undefined ? '' : `?lane=${encodeURIComponent(id)}`}`;
      return boardNeed(answer, {
        task: id => taskPagePath(id, daemon),
        ask: (ferret, id) => href(daemon, 'agenda', 'agenda-ask', { ferret, ask: id }),
        agenda,
        lane,
      });
    }, [answer, daemon, project, agendaOffered]);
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

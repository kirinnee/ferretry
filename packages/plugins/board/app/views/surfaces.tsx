/**
 * EVERY SURFACE THE BOARD DRAWS, built once per daemon from the generated client: the two screens (the board, one
 * task), the panels (a ferret's tasks, a task's progress), the Settings tab and the two renderers (the `task`
 * ask, a `&F12` reference, the `task` and `board` blocks of a chat). The task is READ-ONLY STATUS: nothing here answers, asks or moves a task (#1552). The
 * owner answers in the Agenda; the ask renderer draws that answer row's one plain reference to the task.
 */

import { useOptionalRouter } from '@ferretry/app';
import { createWorkModePanel } from './work-mode-panel.tsx';
import { Loading, RouteLink, useLayoutMode, useNow } from '@ferretry/app/ui';
import type {
  AppComponent,
  PanelProps,
  PluginClient,
  RendererProps,
  ScreenProps,
  SettingsProps,
} from '@ferretry/kernel/manifest';
import { type ReactNode, useEffect, useMemo } from 'react';
import { TASK_ID_PATTERN, formatTaskRef, writtenProgressParts } from '../../contract/index.ts';
import { useBoardTask, useTaskReferenceProof } from '../hooks/use-board.ts';
import { useWayBack } from '../hooks/use-way-back.ts';
import { embedSpecOf } from '../lib/embed-lanes.ts';
import { ferretNamer } from '../lib/board-present.ts';
import type { BoardTaskState } from '../lib/board-store.ts';
import { THIS_MACHINE } from '../lib/machine.ts';
import { navigateTo } from '../lib/navigate.ts';
import { taskPagePath } from '../lib/paths.ts';
import { BoardPage } from './board-page.tsx';
import { createBoardSettings } from './board-settings.tsx';
import { TaskEmbed } from './embed.tsx';
import { BoardDetail } from './detail/board-detail.tsx';
import { createFerretTasks } from './ferret-tasks.tsx';
import { itemWork } from './item-work.tsx';
import { specGate } from './spec-gate.tsx';
import { topicTasks, topicHealthLine } from './topic-tasks.tsx';
import { whoHasIt } from './who-has-it.tsx';
import { useLocationSearch } from './location.ts';
import { taskProse } from './prose.tsx';
import { TaskLine } from './task-line.tsx';
import { TaskReferences } from './task-references.tsx';
import { type BoardRuntime, boardRuntimeOf } from './runtime.ts';
import { MACHINE, useCallsigns, useFerrets, useNamedMachines, useProjectNames } from './surface-hooks.ts';

/** `/board/:project?` — the board. A task id in the address is a link made before a task had a page of its own: it moves there. */
const boardScreen = (runtime: BoardRuntime, client: PluginClient): AppComponent<ScreenProps> => {
  const Former = formerCardScreen(runtime);
  function BoardScreen({ params }: ScreenProps): ReactNode {
    const [search, setSearch] = useLocationSearch();
    const phone = useLayoutMode() === 'drawer';
    const callsigns = useCallsigns(useFerrets(runtime));
    const machines = useNamedMachines(client);
    const named = params.project;
    const withProject = useMemo(() => {
      if (named === undefined) return search;
      const next = new URLSearchParams(search);
      if (next.get('project') === null) next.set('project', named);
      return next.toString();
    }, [named, search]);
    return (
      <BoardPage
        callsigns={callsigns}
        machines={machines}
        onNavigate={navigateTo}
        onSearch={setSearch}
        phone={phone}
        search={withProject}
        store={runtime.store}
      />
    );
  }
  return function BoardOrTask({ params }: ScreenProps): ReactNode {
    const id = params.project?.toUpperCase() ?? '';
    return TASK_ID_PATTERN.test(id) ? <Former params={{ id }} /> : <BoardScreen params={params} />;
  };
};

/** One task on a page of its own: `/task/:id`, and `/card/:id` while it moves the address. */
function TaskPage({ runtime, id }: { readonly runtime: BoardRuntime; readonly id: string }): ReactNode {
  const callsigns = useCallsigns(useFerrets(runtime));
  const names = useMemo(() => ferretNamer(callsigns), [callsigns]);
  const projectName = useProjectNames(runtime);
  const now = useNow();
  return (
    <BoardDetail
      machine={MACHINE}
      names={names}
      now={now}
      onClose={useWayBack()}
      onNavigate={navigateTo}
      projectName={projectName}
      store={runtime.store}
      taskId={id}
    />
  );
}

/** `/task/:id` — one task on a page of its own. */
const taskScreen = (runtime: BoardRuntime): AppComponent<ScreenProps> =>
  function TaskScreen({ params }: ScreenProps): ReactNode {
    return <TaskPage id={params.id ?? ''} runtime={runtime} />;
  };

/**
 * `/card/:id` — the address a link made before the rename still carries (transcripts and agenda text keep them): it
 * shows the task and moves the address to `/task/:id`. The shell's router moves it, so the entry keeps its place in the trail and a
 * link opened cold still has nothing behind it.
 */
const formerCardScreen = (runtime: BoardRuntime): ((props: ScreenProps) => ReactNode) =>
  function FormerCardScreen({ params }: ScreenProps): ReactNode {
    const id = params.id ?? '';
    const navigate = useOptionalRouter()?.navigate;
    useEffect(() => {
      if (id !== '') navigate?.(taskPagePath(id), { replace: true });
    }, [id, navigate]);
    return <TaskPage id={id} runtime={runtime} />;
  };

/** `card.detail` — one task's progress: now, done so far, next, as its ferret last wrote it. */
const taskProgress = (runtime: BoardRuntime): AppComponent<PanelProps> =>
  function TaskProgress({ subject }: PanelProps): ReactNode {
    const id = (subject ?? '').toUpperCase();
    const state = useBoardTask(runtime.store, THIS_MACHINE, id);
    if (state.task === null) {
      if (state.missing) return <p role="status">No task {id}.</p>;
      // A failed read is over: say so and let go of the top bar (a read that never answers must not run it forever).
      if (state.status === 'error')
        return (
          <p role="alert">
            {id} could not be read: {state.error ?? 'the machine did not answer'}.
          </p>
        );
      return <Loading kind="bar" label={`Reading ${id}…`} />;
    }
    const parts = writtenProgressParts(state.task.progress);
    if (parts.length === 0) return <p role="status">{formatTaskRef({ id })} has no progress yet.</p>;
    return (
      <TaskReferences
        connection={THIS_MACHINE}
        ferret={state.task.assignee ?? state.task.owner ?? undefined}
        onNavigate={navigateTo}
        store={runtime.store}
      >
        <section
          aria-label={`Progress of ${formatTaskRef({ id })}`}
          className="fy-card__status"
          data-card-progress={id}
        >
          {parts.map(part => (
            <div className="fy-card__status-part" data-progress-part={part.key} key={part.key}>
              <h5 className="fy-card__status-label">{part.label}</h5>
              {taskProse(part.text, 'ferret')}
            </div>
          ))}
        </section>
      </TaskReferences>
    );
  };

/**
 * `reference:&` — a `&F12` written anywhere: a link when the task exists on this machine, plain text when not. A place that NAMES a task
 * for a reader asks for its title (`as: 'title'`): the link then says the title, and the code only while none is known. A place that LISTS
 * tasks (the folded Tasks of an item) asks for the Table's own line (`as: 'row'`): name, type and status, by the Board's one rule and live.
 */
const taskReferenceRenderer = (runtime: BoardRuntime): AppComponent<RendererProps> =>
  function TaskReference({ value }: RendererProps): ReactNode {
    const written = String(typeof value === 'string' ? value : ((value as { id?: unknown } | null)?.id ?? ''))
      .replace(/^&/u, '')
      .toUpperCase();
    const as = (value as { as?: unknown } | null)?.as;
    const row = as === 'row';
    const known = TASK_ID_PATTERN.test(written);
    const state = useBoardTask(runtime.store, THIS_MACHINE, known ? written : 'F1', { beat: row });
    const read = useMemo(() => (state.task === null ? [] : [state.task]), [state.task]);
    const proves = useTaskReferenceProof(runtime.store, THIS_MACHINE, read);
    if (!known) return <>{`&${written}`}</>;
    if (row) return <TaskRow id={written} state={state} />;
    // Syntax is not proof: it links only when the task is one of this machine's, and reads as plain text otherwise.
    if (!proves(written)) return <>{formatTaskRef({ id: written })}</>;
    return (
      <RouteLink onNavigate={navigateTo} title={state.task?.title} to={taskPagePath(written)}>
        {(as === 'title' ? state.task?.title : undefined) ?? formatTaskRef({ id: written })}
      </RouteLink>
    );
  };

/** A task's line in a list that is not the Board's: one that is gone, or cannot be read, keeps its line and says so. */
function TaskRow({ id, state }: { readonly id: string; readonly state: BoardTaskState }): ReactNode {
  const { task } = state;
  const ref = formatTaskRef({ id });
  return (
    <div className="fy-table" data-task-row={id}>
      {task === null ? (
        <p className="fy-table__note" role="note">
          {state.missing
            ? `${ref} is not on this machine’s board, or you may not see it.`
            : state.status === 'error'
              ? `${ref} could not be read.`
              : `Reading ${ref}…`}
        </p>
      ) : (
        <TaskLine onNavigate={navigateTo} task={task} to={taskPagePath(id)} />
      )}
    </div>
  );
}

/** `reference:&board`: a task, or the tasks under one, live in a ferret's message or item (`embed.tsx`). */
const taskEmbedRenderer = (runtime: BoardRuntime): AppComponent<RendererProps> =>
  function TaskEmbedRenderer({ value }: RendererProps): ReactNode {
    const callsigns = useCallsigns(useFerrets(runtime));
    const names = useMemo(() => ferretNamer(callsigns), [callsigns]);
    const spec = embedSpecOf(value);
    return spec === null ? null : (
      <div className="fy-card-embed">
        <TaskEmbed names={names} spec={spec} store={runtime.store} />
      </div>
    );
  };

export interface BoardSurfaces {
  readonly screens: {
    readonly board: AppComponent<ScreenProps>;
    readonly task: AppComponent<ScreenProps>;
    readonly card: AppComponent<ScreenProps>;
  };
  readonly panels: {
    readonly 'cards-of-ferret': AppComponent<PanelProps>;
    readonly 'ferret-work-mode': AppComponent<PanelProps>;
    readonly 'card-progress': AppComponent<PanelProps>;
    readonly 'topic-tasks': AppComponent<PanelProps>;
    readonly 'topic-health': AppComponent<PanelProps>;
    readonly 'decision-action': AppComponent<PanelProps>;
    readonly 'item-work': AppComponent<PanelProps>;
    readonly 'who-has-it': AppComponent<PanelProps>;
  };
  readonly settings: { readonly board: AppComponent<SettingsProps> };
  readonly renderers: {
    readonly 'reference:&': AppComponent<RendererProps>;
    readonly 'reference:&board': AppComponent<RendererProps>;
  };
}

export const createSurfaces = (client: PluginClient): BoardSurfaces => {
  const runtime = boardRuntimeOf(client);
  return {
    screens: { board: boardScreen(runtime, client), task: taskScreen(runtime), card: formerCardScreen(runtime) },
    panels: {
      'cards-of-ferret': createFerretTasks(runtime),
      'ferret-work-mode': createWorkModePanel(runtime),
      'card-progress': taskProgress(runtime),
      'topic-tasks': topicTasks(runtime),
      'topic-health': topicHealthLine(runtime),
      'decision-action': specGate(runtime),
      'item-work': itemWork(runtime, () => {
        const callsigns = useCallsigns(useFerrets(runtime));
        return useMemo(() => ferretNamer(callsigns), [callsigns]);
      }),
      'who-has-it': whoHasIt(runtime),
    },
    settings: { board: createBoardSettings(client) },
    renderers: {
      'reference:&': taskReferenceRenderer(runtime),
      'reference:&board': taskEmbedRenderer(runtime),
    },
  };
};

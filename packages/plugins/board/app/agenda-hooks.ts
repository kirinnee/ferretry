/**
 * WHAT BOARD PROVIDES TO AGENDA'S ASKS: the two app hooks Agenda offers (`agenda.card-answer`,
 * `agenda.card-reference`), each built per daemon over this half's own client and the one
 * runtime its views share (`boardRuntimeOf`). Agenda draws the ask; Board acts on the task. Neither half imports the
 * other: the hook names and the value shapes are the agreement, and Agenda narrows what it is given.
 *
 * - `agenda.card-answer` — a notice's Start and Close. The daemon's route decides: its refusal comes back in its own words.
 * - `agenda.card-reference` — `&F12` proves only against the task ids this machine holds (`createTaskReferenceResolver`
 *   over `GET /v1/board/ids`, kept live by `board.changed`), and opens the task's page.
 */

import type { AppHookContext, AppHookProviders } from '@ferretry/app';
import { CardIdSchema, type TaskId } from '../contract/index.ts';
import { createBoardActions } from './lib/board-actions.ts';
import type { BoardTaskState } from './lib/board-store.ts';
import { type TaskReferenceResolver, createTaskReferenceResolver } from './lib/task-reference-context.ts';
import { THIS_MACHINE } from './lib/machine.ts';
import { boardPath, taskPagePath } from './lib/paths.ts';
import { type BoardRuntime, boardRuntimeOf } from './views/runtime.ts';

/** A task write's answer, as Agenda reads it. */
type Write<Value = undefined> =
  | ({ readonly ok: true } & (Value extends undefined ? unknown : { readonly value: Value }))
  | { readonly ok: false; readonly status: number; readonly message: string };

/** One task as an ask reads it. */
interface TaskView {
  readonly status: 'idle' | 'loading' | 'ready' | 'failed';
  readonly missing: boolean;
  readonly title?: string | undefined;
}

const refused = (message: string, status = 0): Write<never> => ({ ok: false, status, message });
const NOT_A_TASK = 'that is not a task id';

const taskIdOf = (written: string): TaskId | undefined => {
  const parsed = CardIdSchema.safeParse(written.trim().toUpperCase());
  return parsed.success ? parsed.data : undefined;
};

const STATUS: Readonly<Record<BoardTaskState['status'], TaskView['status']>> = {
  idle: 'idle',
  loading: 'loading',
  ready: 'ready',
  error: 'failed',
};

/** `agenda.card-answer` over one daemon's runtime. */
const taskAnswer = (runtime: BoardRuntime) => {
  const { store } = runtime;
  const actions = createBoardActions({
    store,
    connection: daemonId => (daemonId === THIS_MACHINE.daemonId ? THIS_MACHINE : undefined),
  });
  // A view is the same object while the store's task state is (useSyncExternalStore compares snapshots by identity).
  const views = new WeakMap<BoardTaskState, TaskView>();
  const IDLE: TaskView = Object.freeze({ status: 'idle', missing: false });
  const viewOf = (state: BoardTaskState): TaskView => {
    const known = views.get(state);
    if (known !== undefined) return known;
    const view: TaskView = Object.freeze({
      status: STATUS[state.status],
      missing: state.missing,
      ...(state.task === null ? {} : { title: state.task.title }),
    });
    views.set(state, view);
    return view;
  };
  return {
    subscribe: store.subscribe,
    watch: (task: string): (() => void) => {
      const id = taskIdOf(task);
      return id === undefined ? () => undefined : store.watchTask(THIS_MACHINE, id, { beat: false });
    },
    card: (task: string): TaskView => {
      const id = taskIdOf(task);
      return id === undefined ? IDLE : viewOf(store.taskState(THIS_MACHINE.daemonId, id));
    },
    start: async (
      task: string,
      key: string,
    ): Promise<Write<{ readonly started: boolean; readonly ferret: string }>> => {
      const id = taskIdOf(task);
      if (id === undefined) return refused(NOT_A_TASK);
      const started = await actions.start({ daemonId: THIS_MACHINE.daemonId, id }, key);
      return started.ok
        ? { ok: true, value: { started: started.value.started, ferret: started.value.ferret } }
        : refused(started.error.message, started.error.status);
    },
    drop: async (task: string, reason: string): Promise<Write> => {
      const id = taskIdOf(task);
      if (id === undefined) return refused(NOT_A_TASK);
      const dropped = await actions.drop({ daemonId: THIS_MACHINE.daemonId, id }, reason);
      return dropped.ok ? { ok: true } : refused(dropped.error.message, dropped.error.status);
    },
  };
};

/** `agenda.card-reference` over one daemon's runtime. */
const taskReference = (runtime: BoardRuntime, daemon: string) => {
  const { store } = runtime;
  // The proof is the same function while the id list is the same set, so a reader re-renders only when it changes.
  let last: { readonly ids: ReadonlySet<string> | null; readonly proves: TaskReferenceResolver } | undefined;
  return {
    subscribe: store.subscribe,
    watch: (): (() => void) => {
      store.watchIds(THIS_MACHINE);
      // The id list has no release (`watchIds` keeps it live for the runtime's life), so there is nothing to give back.
      return () => undefined;
    },
    proves: (): TaskReferenceResolver => {
      const ids = store.idsState(THIS_MACHINE.daemonId).ids;
      if (last === undefined || last.ids !== ids)
        last = { ids, proves: createTaskReferenceResolver([], ids ?? undefined) };
      return last.proves;
    },
    // Always under THIS hook's daemon, and only for a real task id: anything else opens the daemon's board.
    href: (id: string): string => {
      const task = taskIdOf(id);
      return task === undefined ? boardPath(undefined, daemon) : taskPagePath(task, daemon);
    },
  };
};

/** The half's `shell.hooks`: Agenda's two, each over this half's client on that daemon. */
export const agendaHooks: AppHookProviders = {
  'agenda.card-answer': ({ client }: AppHookContext) => taskAnswer(boardRuntimeOf(client)),
  'agenda.card-reference': ({ client, daemon }: AppHookContext) => taskReference(boardRuntimeOf(client), daemon),
};

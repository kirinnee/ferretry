/**
 * THE BOARD'S WRITES, as one small set of verbs a page calls: depend, undepend, note, link, drop, edit, start,
 * reparent and create.
 *
 * EVERY VERB NAMES A TASK BY `(daemonId, taskId)`. A task lives on one machine, so a verb is sent to that
 * machine's daemon and no other; there is no "the task named F12" across the fleet.
 *
 * A REFUSAL IS A VALUE. Each verb answers `BoardResult` with {@link BoardMutationError}; nothing throws
 * for an expected refusal (owner only, a dependency cycle). The daemon decides every one.
 */

import {
  type BoardErrorCode,
  type BoardResult,
  type TaskActionRequestInput,
  type TaskCreateRequestInput,
  type TaskId,
  type TaskStartResponse,
  type TaskView,
  boardErr,
} from '../../contract/index.ts';
import type { DaemonBoardStore } from './board-store.ts';
import type { DaemonConnection, DaemonId } from './machine.ts';

/** Why a verb was not applied: the daemon's refusal, or one the PWA knew before asking. */
interface BoardMutationError {
  /** HTTP status; `0` when the verb never left the browser. */
  readonly status: number;
  readonly message: string;
  /** The daemon's code, or the local one: `no-machine` (unpaired). */
  readonly boardCode: BoardErrorCode | 'no-machine' | null;
}

type BoardMutation = BoardResult<TaskView, BoardMutationError>;

type BoardStart = BoardResult<TaskStartResponse, BoardMutationError>;

/** A task, named by its machine and id. */
interface BoardTaskTarget {
  readonly daemonId: DaemonId;
  readonly id: TaskId;
}

type Action<Name extends TaskActionRequestInput['action']> = Extract<TaskActionRequestInput, { readonly action: Name }>;

type BoardDependency = Pick<Action<'depend'>, 'task' | 'until'> & { readonly overrideReason?: string };
type BoardLinkTarget = Omit<Action<'link'>, 'action'>;
type BoardEdit = Omit<Action<'edit'>, 'action'>;

export interface BoardActions {
  depend(target: BoardTaskTarget, dependency: BoardDependency): Promise<BoardMutation>;
  /** Takes a dependency off; the daemon records why. */
  undepend(target: BoardTaskTarget, task: Action<'undepend'>['task'], reason: string): Promise<BoardMutation>;
  note(target: BoardTaskTarget, text: string): Promise<BoardMutation>;
  link(target: BoardTaskTarget, link: BoardLinkTarget): Promise<BoardMutation>;
  drop(target: BoardTaskTarget, reason: string): Promise<BoardMutation>;
  /** Starts a new ferret on the task (or names the live one that holds it); `key` makes a retry of one click safe. */
  start(target: BoardTaskTarget, key?: string): Promise<BoardStart>;
  editField(target: BoardTaskTarget, edit: BoardEdit): Promise<BoardMutation>;
  /** Puts the task under another task, or at the top level with `parent: null`. */
  reparent(target: BoardTaskTarget, parent: Action<'reparent'>['parent'], reason?: string): Promise<BoardMutation>;
  /** Opens a task the owner writes, on one machine. */
  create(daemonId: DaemonId, request: TaskCreateRequestInput): Promise<BoardMutation>;
}

export interface BoardActionsDeps {
  readonly store: Pick<DaemonBoardStore, 'act' | 'create' | 'start'>;
  /** The current pairing of a machine, or `undefined` once it is unpaired. */
  readonly connection: (daemonId: DaemonId) => DaemonConnection | undefined;
}

const unpaired = (daemonId: DaemonId): BoardMutationError => ({
  status: 0,
  message: `machine ${daemonId} is no longer paired`,
  boardCode: 'no-machine',
});

export const createBoardActions = (deps: BoardActionsDeps): BoardActions => {
  const send = async (target: BoardTaskTarget, request: TaskActionRequestInput): Promise<BoardMutation> => {
    const machine = deps.connection(target.daemonId);
    if (machine === undefined) return boardErr(unpaired(target.daemonId));
    return await deps.store.act(machine, target.id, request);
  };

  return {
    depend: (target, { task, until, overrideReason }) =>
      send(target, {
        action: 'depend',
        task,
        until,
        ...(overrideReason === undefined ? {} : { override: { reason: overrideReason } }),
      }),
    undepend: (target, task, reason) => send(target, { action: 'undepend', task, reason }),
    note: (target, text) => send(target, { action: 'note', text }),
    link: (target, link) => send(target, { action: 'link', ...link }),
    drop: (target, reason) => send(target, { action: 'drop', reason }),
    start: async (target, key) => {
      const machine = deps.connection(target.daemonId);
      if (machine === undefined) return boardErr(unpaired(target.daemonId));
      return await deps.store.start(machine, target.id, key);
    },
    editField: (target, edit) => send(target, { action: 'edit', ...edit }),
    reparent: (target, parent, reason) =>
      send(target, { action: 'reparent', parent, ...(reason === undefined ? {} : { reason }) }),
    create: async (daemonId, request) => {
      const machine = deps.connection(daemonId);
      if (machine === undefined) return boardErr(unpaired(daemonId));
      return await deps.store.create(machine, request);
    },
  };
};

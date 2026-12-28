/**
 * THE BOARD, as hooks the pages build on. No markup here: a page takes a model and draws it.
 *
 *   useBoard(store, machines, filters)   every paired machine's tasks, grouped project → lane, with the
 *                                        header's counts; live (`board.changed`) and re-derived every 30s
 *   useBoardTask(store, machine, id)     one task in full, by `(machine, id)`
 *   useBoardTasks(store, machine, ids)   several tasks in full, in the order asked for
 *   useBoardProjects(store, machines)    each machine's projects with their lane sets
 *   useBoardActions(store, ms)           move / reopen / depend / note / link / drop / editField
 *   useBoardFilters(...)                 the filter set read from, and written to, the URL query
 *
 * They take the store and the machines as arguments, like `useProjects`: the page that mounts them says
 * where they read. The filters are the URL's (`project, machine, ferret, kind, pr, state, activity, mine, lane, created, touched`),
 * so a link to a filtered board is the board.
 */

import type { BoardProjectId, TaskId } from '../../contract/index.ts';
import { readPress, useNow } from '@ferretry/app/ui';
import { useCallback, useEffect, useMemo, useReducer, useSyncExternalStore } from 'react';
import { type BoardActions, createBoardActions } from '../lib/board-actions.ts';
import {
  type BoardFilters,
  type BoardMachineData,
  type BoardModel,
  boardFiltersToSearch,
  mergeBoard,
  parseBoardFilters,
  toServerQuery,
} from '../lib/board-model.ts';
import { type TaskReferenceResolver, createTaskReferenceResolver } from '../lib/task-reference-context.ts';
import { boardPrivate } from '../lib/board-private-preference.ts';
import {
  type BoardLoadStatus,
  type BoardMachineSlice,
  type BoardProjectsState,
  type BoardTaskState,
  boardViewKey,
  type DaemonBoardStore,
  IDLE_BOARD_TASK,
} from '../lib/board-store.ts';
import { type DaemonConnection, type DaemonId, pairingKey } from '../lib/machine.ts';

/** A paired machine and the name the page shows for it. */
export interface BoardMachine {
  readonly connection: DaemonConnection;
  readonly name: string;
}

/** One machine's part of the read, as a page reports it. */
interface BoardMachineStatus {
  readonly daemonId: DaemonId;
  readonly machine: string;
  readonly status: BoardLoadStatus;
  readonly error: string | null;
  /** The machine has more tasks than were read; its counts still cover all of it. */
  readonly truncated: boolean;
  /** While its tasks are the ones the device kept: when the machine last said the oldest of them; else `null`. */
  readonly heldAt: number | null;
  /** The version the machine runs, as it said with the read; `null` before one. */
  readonly version: string | null;
  /** What was read of its lanes: their numbers, the read ones, the ones with another page; `null` before a read. */
  readonly lanes: Pick<BoardMachineData, 'laneCounts' | 'moreLanes' | 'readLanes'> | null;
}

export interface BoardView {
  readonly model: BoardModel;
  /** `loading` until the first machine answers; `error` only when every machine failed with nothing to show. */
  readonly status: BoardLoadStatus;
  readonly machines: readonly BoardMachineStatus[];
  /** Re-reads the pages every machine has open now, ahead of the 30-second beat. */
  readonly refresh: () => void;
  /** Reads the next page of one lane of one project on one machine ("Show more"). */
  readonly loadMore: (daemonId: DaemonId, projectId: BoardProjectId, laneId: string) => void;
  /** Reads the next page of every lane that has one (a list, an embed). */
  readonly loadMoreAll: () => void;
}

const machineKey = (machines: readonly BoardMachine[]): string => pairingKey(machines.map(m => m.connection));

const summarise = (statuses: readonly BoardMachineStatus[], anyTasks: boolean): BoardLoadStatus => {
  if (statuses.length === 0) return 'idle';
  if (statuses.some(status => status.status === 'ready')) return 'ready';
  if (anyTasks) return 'ready';
  if (statuses.every(status => status.status === 'error')) return 'error';
  return 'loading';
};

/** What a view reads beside its filters: which lanes, a task's children or some ferrets' tasks, and the page size. */
export interface BoardScope {
  /** The lanes read, by lane id; absent reads every lane the state shows. A phone names the lane under its strip. */
  readonly laneIds?: readonly string[];
  /** The live children of this task, steps included, instead of lanes. */
  readonly parent?: string;
  /** The tasks these ferrets own or hold, instead of lanes. */
  readonly ferrets?: readonly string[];
  /** With `ferrets`: a task read by id so it is on the board whatever the pages hold. */
  readonly focus?: string;
  /** The tasks one page holds: 25 on a phone, 50 on a desktop. */
  readonly limit?: number;
}

/** The board across every machine in `machines`, narrowed by `filters` and read as `options.scope` says. */
export const useBoard = (
  store: DaemonBoardStore,
  machines: readonly BoardMachine[],
  filters: BoardFilters,
  options: { readonly beat?: boolean; readonly scope?: BoardScope } = {},
): BoardView => {
  const connections = useMemo(() => machines.map(machine => machine.connection), [machines]);
  const { scope } = options;
  const query = useMemo(
    () => ({
      ...toServerQuery(filters),
      ...(scope?.laneIds === undefined ? {} : { laneIds: scope.laneIds }),
      ...(scope?.parent === undefined ? {} : { parent: scope.parent }),
      ...(scope?.ferrets === undefined ? {} : { ferrets: scope.ferrets }),
      ...(scope?.focus === undefined ? {} : { focus: scope.focus }),
      ...(scope?.limit === undefined ? {} : { limit: scope.limit }),
    }),
    [filters, scope?.laneIds, scope?.parent, scope?.ferrets, scope?.focus, scope?.limit],
  );
  const key = boardViewKey(query, connections);
  const now = useNow();
  // biome-ignore lint/correctness/useExhaustiveDependencies: the view key is the deliberate dependency
  useEffect(() => store.watch(query, connections, { beat: options.beat }).release, [store, key]);
  const view = useSyncExternalStore(
    store.subscribe,
    () => store.view(key),
    () => null,
  );
  const names = machineKey(machines);
  // biome-ignore lint/correctness/useExhaustiveDependencies: names are keyed by the pairings
  return useMemo(() => {
    const data: BoardMachineData[] = [];
    const statuses: BoardMachineStatus[] = [];
    for (const { connection, name } of machines) {
      const slice: BoardMachineSlice | undefined = view?.slices.get(connection.daemonId);
      statuses.push({
        daemonId: connection.daemonId,
        machine: name,
        status: slice?.status ?? 'loading',
        error: slice?.error ?? null,
        truncated: slice?.truncated ?? false,
        heldAt: slice?.heldAt ?? null,
        version: slice?.version ?? null,
        lanes: slice ?? null,
      });
      if (slice === undefined) continue;
      data.push({
        daemonId: connection.daemonId,
        machine: name,
        version: slice.version,
        cards: [...slice.cards.values()],
        counts: slice.counts,
        quarantined: slice.quarantined,
        laneCounts: slice.laneCounts,
        moreLanes: slice.moreLanes,
        readLanes: slice.readLanes,
      });
    }
    const model = mergeBoard(data, filters, now);
    return {
      model,
      status: summarise(statuses, model.cards.length > 0),
      machines: statuses,
      refresh: () => {
        // Every caller is a person's press (Try again): the read asks for the passkey itself, even after a Cancel.
        for (const { connection } of machines) void store.refresh(key, connection.daemonId, readPress(true));
      },
      loadMore: (daemonId, projectId, laneId) => void store.loadMore(key, daemonId, projectId, laneId),
      loadMoreAll: () => {
        for (const { connection } of machines) void store.loadMoreAll(key, connection.daemonId);
      },
    };
  }, [view, filters, names, key, store]);
};

/** One task in full, read from the machine that owns it. `machine` is `undefined` once it is unpaired. */
export const useBoardTask = (
  store: DaemonBoardStore,
  machine: DaemonConnection | undefined,
  id: TaskId,
  options: { readonly beat?: boolean } = {},
): BoardTaskState => {
  const daemonId = machine?.daemonId;
  const beat = options.beat !== false;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the pairing is the deliberate key
  useEffect(
    () => (machine === undefined ? undefined : store.watchTask(machine, id, { beat })),
    [store, daemonId, id, beat],
  );
  return useSyncExternalStore(
    store.subscribe,
    () => (daemonId === undefined ? IDLE_BOARD_TASK : store.taskState(daemonId, id)),
    () => IDLE_BOARD_TASK,
  );
};

/** Several tasks in full, in the order asked for; each is watched while the caller is mounted. */
export const useBoardTasks = (
  store: DaemonBoardStore,
  machine: DaemonConnection,
  ids: readonly TaskId[],
  options: { readonly beat?: boolean } = {},
): readonly BoardTaskState[] => {
  const beat = options.beat !== false;
  const [, bump] = useReducer((count: number) => count + 1, 0);
  const wanted = ids.join('\u0000');
  // biome-ignore lint/correctness/useExhaustiveDependencies: the joined ids are the deliberate key
  useEffect(() => {
    const releases = ids.map(id => store.watchTask(machine, id, { beat }));
    const stop = store.subscribe(bump);
    return () => {
      stop();
      for (const release of releases) release();
    };
  }, [store, machine.daemonId, wanted, beat]);
  return ids.map(id => store.taskState(machine.daemonId, id));
};

/** Each machine's projects and lane sets;  */
export const useBoardProjects = (
  store: DaemonBoardStore,
  machines: readonly DaemonConnection[],
): ReadonlyMap<DaemonId, BoardProjectsState> => {
  const key = pairingKey(machines);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the pairings' facts are the deliberate key
  useEffect(() => {
    const releases = machines.map(machine => store.watchProjects(machine));
    return () => {
      for (const release of releases) release();
    };
  }, [store, key]);
  // The states are identity-stable but a list of them is not, so the store's changes are counted instead.
  const [tick, bump] = useReducer((count: number) => count + 1, 0);
  useEffect(() => store.subscribe(bump), [store]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `tick` is the store's change count
  return useMemo(
    () => new Map(machines.map(machine => [machine.daemonId, store.projectsState(machine.daemonId)] as const)),
    [key, tick, store],
  );
};

/** The write verbs, bound to the machines currently paired. */
export const useBoardActions = (store: DaemonBoardStore, machines: readonly DaemonConnection[]): BoardActions => {
  const key = pairingKey(machines);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the pairings' facts are the deliberate key
  return useMemo(
    () =>
      createBoardActions({
        store,
        connection: daemonId => machines.find(machine => machine.daemonId === daemonId),
      }),
    [store, key],
  );
};

/** The filter set a URL's query names, and the way to write a new one back as a query string. */
export const useBoardFilters = (
  search: string,
  navigate: (search: string) => void,
): readonly [BoardFilters, (next: BoardFilters) => void] => {
  const showPrivate = useSyncExternalStore(boardPrivate.subscribe, boardPrivate.snapshot, () => false);
  const defaults = useMemo(() => ({ agents: showPrivate }), [showPrivate]);
  const filters = useMemo(() => parseBoardFilters(search, defaults), [search, defaults]);
  const set = useCallback(
    (next: BoardFilters) => {
      // Only the toggle itself changes the device's choice: a link that said `agents=1` does not. The toggle
      // writes the choice into the link too (`agents=1`; off is the plain link, as the device now defaults to off).
      const toggled = next.agents !== filters.agents;
      if (toggled) boardPrivate.set(next.agents);
      navigate(boardFiltersToSearch(next, toggled ? undefined : { agents: showPrivate }).toString());
    },
    [filters.agents, navigate, showPrivate],
  );
  return [filters, set];
};

const NO_TASKS: readonly { readonly id: string }[] = [];

/**
 * Whether a written task id proves out on `machine`: the task ids the machine holds (read once, kept live by
 * `board.changed`) plus the task the caller has already read in full. Syntax is not proof, so until the ids are
 * known nothing links.
 */
export const useTaskReferenceProof = (
  store: DaemonBoardStore,
  machine: DaemonConnection | undefined,
  read: readonly { readonly id: string }[] = NO_TASKS,
): TaskReferenceResolver => {
  const daemonId = machine?.daemonId;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the pairing is the deliberate key
  useEffect(() => {
    if (machine !== undefined) store.watchIds(machine);
  }, [store, daemonId]);
  const ids = useSyncExternalStore(
    store.subscribe,
    () => (daemonId === undefined ? null : store.idsState(daemonId).ids),
    () => null,
  );
  return useMemo(() => createTaskReferenceResolver(read, ids ?? undefined), [read, ids]);
};

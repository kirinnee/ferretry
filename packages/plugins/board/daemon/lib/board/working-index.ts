/**
 * What a write or a card view judges against, loaded from the store by index instead of read whole.
 *
 * - {@link workingIndex}: every OPEN card (the clash queue reads their file claims, the dependency walks their edges),
 *   the card itself with its neighbourhood, and each card a request names with the cards its dependency and parent
 *   chains reach. A closed card nothing here points at is not read.
 * - {@link writeStamp}, {@link namedByAction}, {@link namedByCreate}, {@link readsOpenBoard}: a request's stamp and what it names.
 */
import type { TaskActionRequest, Task, TaskCreateRequest, TaskId } from '../../../contract/index.ts';
import { requestDigest } from '@ferretry/kernel/worker-db';
import type { BoardCaller } from './authority.ts';
import { BoardIndex } from './graph.ts';
import type { BoardStore, WriteStamp } from './ports.ts';

export async function workingIndex(
  store: Pick<BoardStore, 'read' | 'neighbourhood' | 'many'>,
  machineId: string,
  around: TaskId | undefined,
  named: readonly TaskId[],
  openBoard = true,
): Promise<BoardIndex> {
  const cards = new Map<TaskId, Task>();
  if (openBoard) for (const task of (await store.read('open')).cards) cards.set(task.id, task);
  if (around !== undefined) for (const task of await store.neighbourhood(around)) cards.set(task.id, task);
  for (let wanted = named.filter(id => !cards.has(id)); wanted.length > 0; ) {
    const fetched = await store.many(wanted);
    for (const task of fetched) cards.set(task.id, task);
    // What the fetched cards point at: their parents and the cards they depend on (a cycle or a loop walks them).
    wanted = [
      ...new Set(
        fetched.flatMap(task => [
          ...(task.parent === null ? [] : [task.parent.id]),
          ...task.dependsOn.map(dependency => dependency.task.id),
        ]),
      ),
    ].filter(id => !cards.has(id));
  }
  return new BoardIndex([...cards.values()], machineId);
}

/**
 * The stamp of a write that carries a request id: scoped to who asked (an id is only meaningful per caller), digested
 * over what was asked, so the same id with another body is refused rather than answered with the first one's result.
 */
export const writeStamp = (
  caller: BoardCaller,
  requestId: string,
  asked: unknown,
  onReplay: () => void,
): WriteStamp => ({
  caller:
    caller.kind === 'ferret'
      ? `ferret:${caller.ferret}`
      : caller.kind === 'owner'
        ? `owner:${caller.via ?? 'app'}`
        : 'daemon',
  requestId,
  digest: requestDigest(asked ?? null),
  onReplay,
});

/**
 * Whether judging an action reads the OTHER open cards: a file claim queues behind a clash, a PR link reads what another
 * card already caches of it, a dependency walks the graph. The rest (a move, a note, an assign…) judge the card, its
 * neighbourhood and what they name, so they never scan the open board.
 */
export const readsOpenBoard = (request: TaskActionRequest): boolean => {
  switch (request.action) {
    case 'move':
    case 'note':
    case 'focus':
    case 'assign':
    case 'claim':
    case 'order':
    case 'snooze':
    case 'visibility':
    case 'block':
    case 'unblock':
    case 'drop':
    case 'reopen':
    case 'clarify':
    case 'adopt':
      return false;
    default:
      return true;
  }
};

/** The other cards an action names: its judgment reads them (and what they reach) besides the open board. */
export const namedByAction = (request: TaskActionRequest): readonly TaskId[] => {
  switch (request.action) {
    case 'depend':
      return [request.task.id];
    case 'reparent':
      return request.parent === null ? [] : [request.parent.id];
    default:
      return [];
  }
};

/** The other cards a new task names: its parent and what it depends on. */
export const namedByCreate = (request: TaskCreateRequest): readonly TaskId[] => [
  ...(request.parent === null ? [] : [request.parent.id]),
  ...request.dependsOn.map(dependency => dependency.task.id),
];

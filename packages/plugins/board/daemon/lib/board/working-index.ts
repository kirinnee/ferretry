/**
 * What a write or a card view judges against, loaded from the store by index instead of read whole.
 *
 * - {@link workingIndex}: every OPEN card (the clash queue reads their file claims, the dependency walks their edges),
 *   the card itself with its neighbourhood, and each card a request names with the cards its dependency and parent
 *   chains reach. A closed card nothing here points at is not read.
 * - {@link writeStamp}, {@link namedByAction}, {@link namedByCreate}, {@link readsOpenBoard}: a request's stamp and what it names.
 */
import type {
  AskRef,
  BoardProjectId,
  BoardQuery,
  LaneSet,
  Task,
  TaskActionRequest,
  TaskCreateRequest,
  TaskId,
  TaskRef,
} from '../../../contract/index.ts';
import { requestDigest } from '@ferretry/kernel/worker-db';
import type { BoardCaller } from './authority.ts';
import { BoardIndex } from './graph.ts';
import type { BoardSnapshot, BoardStore, ClosedCountScope, WriteStamp } from './ports.ts';

/** The tasks a task's derivations name beyond itself: its parent, dependencies and recorded Work holds. */
const referencedBy = (tasks: Iterable<Task>): readonly TaskId[] => [
  ...new Set(
    [...tasks].flatMap(task => [
      ...(task.parent === null ? [] : [task.parent.id]),
      ...task.dependsOn.map(dependency => dependency.task.id),
      ...(task.work?.made ?? []),
      ...(task.work?.discovery?.outcome?.outcome === 'fanned-out' ? task.work.discovery.outcome.children : []),
    ]),
  ),
];

/**
 * The open board as the whole-board derivations read it, from the index instead of every card ever: the open cards,
 * the closed or dropped children of any card here (a parent's roll-up counts them) and the cards they name (parents,
 * dependencies and recorded Work holds; a closed blocker still resolves). Nothing else is read.
 */
export async function openWorking(store: Pick<BoardStore, 'read' | 'many' | 'childrenOf'>): Promise<BoardSnapshot> {
  const snapshot = await store.read('open');
  const cards = new Map<TaskId, Task>(snapshot.cards.map(task => [task.id, task]));
  for (let level: readonly TaskId[] = [...cards.keys()]; level.length > 0; ) {
    const fresh = (await store.childrenOf(level)).filter(task => !cards.has(task.id));
    for (const task of fresh) cards.set(task.id, task);
    level = fresh.map(task => task.id);
  }
  for (let wanted = referencedBy(cards.values()).filter(id => !cards.has(id)); wanted.length > 0; ) {
    const fetched = await store.many(wanted);
    for (const task of fetched) cards.set(task.id, task);
    wanted = referencedBy(fetched).filter(id => !cards.has(id));
  }
  return { cards: [...cards.values()], quarantined: snapshot.quarantined };
}

/** The open board as an index: {@link openWorking}, the ONE read the merge gate, the settle and a write's clash queue all share. */
export async function openIndex(
  store: Pick<BoardStore, 'read' | 'many' | 'childrenOf'>,
  machineId: string,
): Promise<BoardIndex> {
  return new BoardIndex((await openWorking(store)).cards, machineId);
}

/**
 * The index a whole-board read derives from. A scan of every task (`all`, a search) lists only UNARCHIVED tasks, so the
 * parent of a listed task may be an archived one that is not in the list; a topic is read through the top task, so the
 * chain is resolved by indexed reads (`many`: a primary-key lookup per id, archived rows included) and put in the INDEX
 * only. The list itself is never widened: an archived ancestor gives its topic and is not shown. The open board
 * (`open`) already holds its parents ({@link openWorking}).
 */
export async function listedIndex(
  ports: { readonly store: Pick<BoardStore, 'many'>; readonly machineId: () => string | undefined },
  cards: readonly Task[],
  open: boolean,
): Promise<BoardIndex> {
  const machineId = ports.machineId() ?? '';
  if (open) return new BoardIndex(cards, machineId);
  const known = new Map<TaskId, Task>(cards.map(task => [task.id, task]));
  const local = (ref: TaskRef): boolean => ref.machineId === undefined || ref.machineId === machineId;
  // A listed task's blocks read the tasks they name, and an archived target still resolves by id (the Open view and a
  // point read answer the same): the dependency targets of the LISTED tasks join the index with the parent chains.
  const parents = (tasks: Iterable<Task>): readonly TaskId[] => [
    ...new Set([...tasks].flatMap(task => (task.parent !== null && local(task.parent) ? [task.parent.id] : []))),
  ];
  const targets = [...cards].flatMap(task =>
    task.dependsOn.filter(dependency => local(dependency.task)).map(dependency => dependency.task.id),
  );
  for (
    let wanted = [...new Set([...parents(known.values()), ...targets])].filter(id => !known.has(id));
    wanted.length > 0;
  ) {
    const fetched = await ports.store.many(wanted);
    for (const task of fetched) known.set(task.id, task);
    wanted = parents(fetched).filter(id => !known.has(id));
  }
  return new BoardIndex([...known.values()], machineId);
}

export async function workingIndex(
  store: Pick<BoardStore, 'read' | 'neighbourhood' | 'many' | 'childrenOf'>,
  machineId: string,
  around: TaskId | undefined,
  named: readonly TaskId[],
  openBoard = true,
): Promise<BoardIndex> {
  const cards = new Map<TaskId, Task>();
  // The board the merge gate reads (`openWorking`), never a narrower one: the clash queue, the settle and the gate must agree.
  if (openBoard) for (const task of (await openWorking(store)).cards) cards.set(task.id, task);
  if (around !== undefined) for (const task of await store.neighbourhood(around)) cards.set(task.id, task);
  // The walk follows the named cards' parents and dependency edges THROUGH cards already loaded (a loop closes through
  // closed tasks the open board never held): a card is read once and its edges are followed once.
  const walked = new Set<TaskId>();
  for (let wanted = [...new Set(named)]; wanted.length > 0; ) {
    const missing = wanted.filter(id => !cards.has(id));
    if (missing.length > 0) for (const task of await store.many(missing)) cards.set(task.id, task);
    for (const id of wanted) walked.add(id);
    wanted = referencedBy(wanted.flatMap(id => cards.get(id) ?? [])).filter(id => !walked.has(id));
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
  onReplay?: () => void,
): WriteStamp => ({
  caller:
    caller.kind === 'ferret'
      ? `ferret:${caller.ferret}`
      : caller.kind === 'owner'
        ? `owner:${caller.via ?? 'app'}`
        : 'daemon',
  requestId,
  digest: requestDigest(asked ?? null),
  ...(onReplay === undefined ? {} : { onReplay }),
});

/**
 * The stamp of a write the DAEMON makes on its own: its request id is named by the event that caused it (a watcher
 * edge, a gate entry, a sweep tick and the card), so the same event applied twice is one write.
 */
export const daemonStamp = (key: string, asked: unknown, onReplay: () => void): WriteStamp => ({
  caller: 'daemon',
  requestId: key,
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
    case 'drop':
    case 'clarify':
    case 'adopt':
      return false;
    // A block on a task is a dependency of its kind: it walks the graph like `depend`; a block on the world judges the card.
    // A typed unblock of a wait on a task re-settles the clash queue (`settlesClashes`): it reads the board the gate reads.
    case 'block':
    case 'unblock':
      return request.on !== undefined;
    default:
      return true;
  }
};

/**
 * Whether the write touches the waits or claims of a task: a dependency, a block or unblock that names a task (the same rules
 * as a dependency), an undepend, a move under another parent, a PR link, a file claim or release. Such a write ends by settling the
 * clash queue (`settleClashes`: every wait the merge gate holds is a stored row), and two of them must not be judged at once
 * (each would be read against a graph without the other and a loop could close). They run one at a time board-wide.
 */
export const writesDependencyGraph = (request: TaskActionRequest): boolean => {
  switch (request.action) {
    case 'depend':
    case 'undepend':
    // A reopen of a dropped task brings its recorded Work holds back: it is judged on the whole graph, alone.
    case 'reopen':
    case 'reparent':
      return true;
    case 'block':
    case 'unblock':
      return request.on !== undefined;
    // A release too: it moves the unit's place in the claim order, so the waits of the tasks it clashed with change.
    case 'file':
      return true;
    case 'link':
      return request.pr !== undefined;
    default:
      return false;
  }
};

/** The other cards an action names: its judgment reads them (and what they reach) besides the open board. */
export const namedByAction = (request: TaskActionRequest): readonly TaskId[] => {
  switch (request.action) {
    case 'depend':
      return [request.task.id];
    case 'block':
    case 'unblock':
      return request.on === undefined ? [] : [request.on.id];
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

/** What a new task is made from besides the request. */
export interface NewTaskFacts {
  readonly machineId: string;
  readonly caller: BoardCaller;
  readonly owner: string;
  readonly projectId: BoardProjectId;
  readonly laneSet: LaneSet;
  readonly index: BoardIndex;
  /** The owner's Yes the task rests on, when that is what let a ferret make it. */
  readonly approval?: AskRef;
  /** The topic of the agenda the task is made for, when it is made for one. */
  readonly topic?: AskRef;
}

/** The closed-card count the page's header shows: the cards its query scopes (state and activity aside). */
export const closedScopeOf = (query: BoardQuery): ClosedCountScope => ({
  ...(query.project === undefined ? {} : { project: query.project }),
  ...(query.ferret === undefined ? {} : { ferret: query.ferret }),
  ...(query.kind === undefined ? {} : { kind: query.kind }),
  // Steps are never counted unless the query asks for the private ones.
  visibility: query.visibility === 'private' ? 'private' : 'public',
});

/**
 * The view's cursor into the child page: the oldest `seq` of the newest `n` events, when older ones exist. The newest
 * events a read carries are one unbroken run of `seq` (the tail it actually read, which a too-large read halves);
 * beyond that run the window holds only structural events, with gaps between them. The cursor never reaches past the
 * run, so every event between a gap and the tail is still reached through `historyBefore`.
 */
export const historyCursor = (task: Task, n: number): { readonly historyBefore?: number } => {
  const { history } = task;
  let run = history.length - 1;
  while (run > 0 && (history[run - 1]?.seq ?? 0) === (history[run]?.seq ?? 0) - 1) run -= 1;
  const oldest = history[Math.max(run, history.length - n, 0)]?.seq;
  return oldest !== undefined && oldest > 1 ? { historyBefore: oldest } : {};
};

import { taskVisibility } from '../../daemon/lib/board/visibility.ts';
import {
  type TaskActor,
  type BoardChangedEvent,
  type BoardProjectId,
  type BoardQuarantinedTask,
  type BoardSkip,
  type CardStage,
  type Task,
  type TaskId,
  factsFromHistory,
  type TaskKind,
  type TaskRef,
  TASK_KIND_PREFIX,
  workLaneOfTask,
  type WorkLaneId,
  taskIdPrefix,
} from '../../contract/index.ts';
import {
  type TaskAskLinkSource,
  type HelperDirectory,
  type BoardChangeSink,
  type BoardServiceDependencies,
  type BoardSnapshot,
  type BoardScope,
  BoardUnavailableError,
  type BoardCreated,
  type BoardEventsPage,
  type ClosedCountScope,
  type BoardChanges,
  type DonePageCursor,
  type LanePageCursor,
  type LaneRef,
  type TaskPage,
  BoardError,
  type BoardStore,
  type DroppedBy,
  type WriteGuard,
  type WriteOptions,
  type WriteStamp,
  type BoardWrite,
  LivenessActivityDeriver,
  type FerretFocus,
  type FerretLiveness,
  type FerretLivenessSource,
  type FerretNames,
  type FerretParents,
  type FerretRoster,
  type ProjectBoards,
} from '../../daemon/lib/board/index.ts';

/** An agenda that names no task. */
const NO_ASKS: TaskAskLinkSource = { asksFor: async () => new Map() };

export const MACHINE = 'machine-1';
export const NOW = '2026-10-30T10:00:00.000Z';
export const PROJECT = '11111111-1111-4111-8111-111111111111';
export const OTHER_PROJECT = '22222222-2222-4222-8222-222222222222';

/** The names fake every world uses: a ferret is named by its id, so a recorded actor is predictable. */
export const NAMES: FerretNames = { nameOf: async ferret => ferret };

/** A ferret as a task records it, named as {@link NAMES} names it. */
export const ferretActor = (ferret: string): Extract<TaskActor, { kind: 'ferret' }> => ({
  kind: 'ferret',
  name: ferret,
  ferret,
});

const ferret = ferretActor;

/**
 * The lane a fixture task should read as, by name. The pre-5.0 lane names stay as spellings of the stage that reads as that lane
 * (`todo` is New, `implement` is Doing, `review` and `merged` are Built…): a fixture says where the task stands, and the
 * stage and the holder it gets are what make that lane derive.
 */
const FIXTURE_LANES: Readonly<
  Record<string, { readonly stage: CardStage; readonly held?: true; readonly proving?: true }>
> = {
  new: { stage: 'triage' },
  todo: { stage: 'triage' },
  discovery: { stage: 'discovery' },
  investigate: { stage: 'discovery' },
  spec: { stage: 'spec' },
  plan: { stage: 'spec' },
  ready: { stage: 'work' },
  doing: { stage: 'work', held: true },
  implement: { stage: 'work', held: true },
  built: { stage: 'built' },
  review: { stage: 'built' },
  merged: { stage: 'built' },
  released: { stage: 'built' },
  proving: { stage: 'built', proving: true },
  tested: { stage: 'built', proving: true },
  done: { stage: 'done' },
  closed: { stage: 'done' },
  parked: { stage: 'parked' },
};

/** An ask a ferret wrote on its own (no owner named, no owner words): the task is the agent's, so a ferret's start takes the quick path. */
export const AGENT_ASK = { text: 'build the board', source: 'session:lead' } as const;

/** A stored task: `F1` by ferret `lead`, in Triage (stage triage), unless told otherwise (`laneId` names the lane it should read as). */
export const boardTask = (given: Omit<Partial<Task>, 'laneId'> & { readonly laneId?: string } = {}): Task => {
  const { laneId: named, ...rest } = given;
  const overrides: Partial<Task> = rest;
  const id = overrides.id ?? 'F1';
  const fixture = named === undefined ? undefined : FIXTURE_LANES[named];
  const work: Task['work'] =
    overrides.work ??
    (fixture?.proving === true
      ? { kind: 'make', stage: 'built', proof: { via: 'watch', since: NOW } }
      : { kind: 'make', stage: fixture?.stage ?? 'triage' });
  const assignee = 'assignee' in overrides ? (overrides.assignee ?? null) : fixture?.held === true ? 'worker' : null;
  const laneId = workLaneOfTask({ work, assignee });
  const built: Task = {
    format: 1,
    id,
    machineId: MACHINE,
    projectId: PROJECT,
    laneId,
    kind: 'feature',
    title: 'Board store',
    summary: '',
    ask: { text: 'build the board', source: 'owner' },
    clarifications: [],
    premise: '',
    context: '',
    terms: [],
    brief: '',
    howToTest: '',
    owner: 'lead',
    assignee,
    parent: null,
    dependsOn: [],
    blocked: null,
    dropped: null,
    work,
    links: { prs: [], branch: null, commits: [], docs: [] },
    files: [],
    order: null,
    createdAt: NOW,
    createdBy: ferret('lead'),
    history: [{ seq: 1, at: NOW, actor: ferret('lead'), type: 'created', laneId }],
    ...overrides,
  };
  // The card's facts are what its history gives, unless a test names them: the store keeps them with every event.
  return { ...built, facts: overrides.facts ?? factsFromHistory(built.history) };
};

/** The task with this history and the facts that history gives (the store keeps them with every event it writes). */
export const withHistory = (task: Task, history: Task['history']): Task => ({
  ...task,
  history,
  facts: factsFromHistory(history),
});

/** A triaged task at work that untriaged fixtures are PARTS of ({@link asParts}). {@link MemoryBoardStore.ofParts} finds it, and lists it nowhere. */
export const LEAD_TASK = 'F9001' as TaskId;

const leadTask = (): Task =>
  boardTask({
    id: LEAD_TASK,
    ask: AGENT_ASK,
    work: {
      kind: 'make',
      stage: 'work',
      triage: {
        kind: 'make',
        size: 'medium',
        clarity: {
          answers: {
            doneCheckable: true,
            placeKnown: true,
            approachKnown: true,
            inputsReachable: true,
            noBlockingUnknowns: true,
            easyToUndo: true,
          },
          goalUnclear: false,
        },
        assumptions: [],
        discovery: null,
        risk: { level: 'low', tags: [] },
        emergency: false,
      },
    },
  });

/** The tasks as a lead hands them to its helpers: those a ferret made and nobody triaged stand under {@link LEAD_TASK}, so they may begin. */
const asParts = (tasks: readonly Task[]): Task[] =>
  tasks.map(task =>
    task.parent === null &&
    task.ask.source !== 'owner' &&
    task.work.triage === undefined &&
    task.work.stage === 'triage'
      ? { ...task, parent: { id: LEAD_TASK } }
      : task,
  );

/** A store in memory with the port's contract: per-id writes, quarantine refusals, a counter. */
export class MemoryBoardStore implements BoardStore {
  readonly cards = new Map<TaskId, Task>();
  readonly writes: Task[] = [];
  private readonly counters = new Map<string, number>();

  /** Tasks it finds by id, and lists nowhere. */
  private readonly beyond = new Map<TaskId, Task>();

  constructor(
    tasks: readonly Task[] = [],
    readonly quarantined: readonly BoardQuarantinedTask[] = [],
  ) {
    for (const entry of tasks) this.cards.set(entry.id, entry);
  }

  /** The store of {@link asParts}, with the triaged task they are parts of. */
  static ofParts(tasks: readonly Task[]): MemoryBoardStore {
    const store = new MemoryBoardStore(asParts(tasks));
    store.beyond.set(LEAD_TASK, leadTask());
    return store;
  }

  private find(id: TaskId): Task | undefined {
    return this.cards.get(id) ?? this.beyond.get(id);
  }

  async read(scope: BoardScope = 'all'): Promise<BoardSnapshot> {
    const cards = [...this.cards.values()];
    // The real store's open scope needs the lane's category, which the memory store does not know: every card the
    // tests hold that is not dropped reads as open (a closed one is still resolved through `get`/`many`).
    return {
      cards: scope === 'open' ? cards.filter(task => task.dropped === null) : cards,
      quarantined: this.quarantined,
    };
  }

  async get(id: TaskId): Promise<Task | undefined> {
    return this.find(id);
  }

  async droppedBy(id: TaskId): Promise<DroppedBy | undefined> {
    const task = this.find(id);
    const actor = task?.dropped === null ? undefined : task?.history.findLast(event => event.type === 'dropped')?.actor;
    return actor === undefined
      ? undefined
      : actor.kind === 'ferret'
        ? { kind: 'ferret', ferret: actor.ferret }
        : { kind: actor.kind };
  }

  async many(ids: readonly TaskId[]): Promise<readonly Task[]> {
    return ids.flatMap(id => this.find(id) ?? []);
  }

  /** The card, its ancestors, its live descendants, and what it depends on and what depends on it. */
  async neighbourhood(id: TaskId): Promise<readonly Task[]> {
    const card = this.cards.get(id);
    if (card === undefined && this.quarantined.some(entry => entry.id === id))
      throw new BoardError('not-found', `task &${id} is quarantined: its card is damaged and kept as evidence`);
    if (card === undefined) return [];
    const seen = new Map<TaskId, Task>([[id, card]]);
    for (
      let parent = card.parent === null ? undefined : this.find(card.parent.id);
      parent !== undefined && !seen.has(parent.id);
    ) {
      seen.set(parent.id, parent);
      parent = parent.parent === null ? undefined : this.find(parent.parent.id);
    }
    for (let queue = [card]; queue.length > 0; ) {
      const next: Task[] = [];
      for (const each of this.cards.values())
        if (
          each.dropped === null &&
          each.parent !== null &&
          queue.some(q => q.id === each.parent?.id) &&
          !seen.has(each.id)
        ) {
          seen.set(each.id, each);
          next.push(each);
        }
      queue = next;
    }
    for (const dependency of card.dependsOn) {
      const found = this.cards.get(dependency.task.id);
      if (found !== undefined) seen.set(found.id, found);
    }
    for (const each of this.cards.values()) if (each.dependsOn.some(d => d.task.id === id)) seen.set(each.id, each);
    for (const next of card.work.next ?? []) {
      const found = this.cards.get(next as TaskId);
      if (found !== undefined) seen.set(found.id, found);
    }
    return [...seen.values()];
  }

  async allocateId(kind: TaskKind): Promise<TaskId> {
    const prefix = taskIdPrefix(kind);
    const highest = Math.max(
      0,
      ...[...this.cards.keys()].filter(id => id.startsWith(prefix)).map(id => Number(id.slice(1))),
    );
    const next = Math.max(this.counters.get(prefix) ?? 0, highest) + 1;
    this.counters.set(prefix, next);
    return `${prefix}${next}`;
  }

  /** The requests answered, by caller and id: a replay answers the first one's id and decides nothing (the real contract). */
  private readonly requests = new Map<
    string,
    { readonly digest: string; readonly id: TaskId; readonly answer?: unknown }
  >();

  async childrenOf(ids: readonly TaskId[]): Promise<readonly Task[]> {
    return [...this.cards.values()].filter(
      task => task.dropped === null && task.parent !== null && ids.includes(task.parent.id),
    );
  }

  async cardEvents(id: TaskId, page: { readonly before?: number; readonly limit: number }): Promise<BoardEventsPage> {
    const found = (this.cards.get(id)?.history ?? [])
      .filter(event => page.before === undefined || event.seq < page.before)
      .reverse();
    const shown = found.slice(0, page.limit);
    return { events: shown, before: found.length > shown.length ? (shown.at(-1)?.seq ?? null) : null };
  }

  /** Closed here means a card in the Done lane. */
  async closedCount(scope: ClosedCountScope): Promise<number> {
    return [...this.cards.values()].filter(
      task =>
        task.laneId === 'done' &&
        task.dropped === null &&
        (scope.project === undefined || task.projectId === scope.project) &&
        (scope.ferret === undefined || task.owner === scope.ferret || task.assignee === scope.ferret) &&
        (scope.kind === undefined || task.id.startsWith(TASK_KIND_PREFIX[scope.kind])),
    ).length;
  }

  /** The change feed: one entry per write (a card id, or a tombstone), numbered from 1. */
  readonly feed: { readonly id: TaskId; readonly tombstone: boolean }[] = [];
  /** Where the feed's floor is: a `since` below it is a reset. */
  floor = 0;

  private mark(id: TaskId, tombstone = false): void {
    this.feed.push({ id, tombstone });
  }

  /** A card leaves the board (archived): its tombstone is a change. */
  archive(id: TaskId): void {
    this.cards.delete(id);
    this.mark(id, true);
  }

  private static order(task: Task): number {
    return task.order ?? Number.MAX_SAFE_INTEGER;
  }

  private static touched(task: Task): string {
    return task.history.at(-1)?.at ?? task.createdAt;
  }

  /** The lane index's order: manual order, then newest change, then id (padded, as `idk`). */
  private static idk(id: TaskId): string {
    return `${id.slice(0, 1)}${id.slice(1).padStart(9, '0')}`;
  }

  async lanePage(
    lane: LaneRef,
    page: { readonly limit: number; readonly after?: LanePageCursor },
  ): Promise<TaskPage<LanePageCursor>> {
    const ordered = [...this.cards.values()]
      .filter(
        task =>
          task.projectId === lane.project &&
          task.laneId === lane.lane &&
          taskVisibility(task) === (lane.visibility ?? 'public'),
      )
      .sort(
        (left, right) =>
          MemoryBoardStore.order(left) - MemoryBoardStore.order(right) ||
          MemoryBoardStore.touched(right).localeCompare(MemoryBoardStore.touched(left)) ||
          MemoryBoardStore.idk(left.id).localeCompare(MemoryBoardStore.idk(right.id)),
      );
    const key = (task: Task): LanePageCursor => ({
      ordKey: MemoryBoardStore.order(task),
      updatedAt: MemoryBoardStore.touched(task),
      idk: MemoryBoardStore.idk(task.id),
    });
    const after = page.after;
    const rest =
      after === undefined
        ? ordered
        : ordered.filter(task => {
            const own = key(task);
            return (
              own.ordKey > after.ordKey ||
              (own.ordKey === after.ordKey && own.updatedAt < after.updatedAt) ||
              (own.ordKey === after.ordKey && own.updatedAt === after.updatedAt && own.idk > after.idk)
            );
          });
    const shown = rest.slice(0, page.limit);
    const last = shown.at(-1);
    return { cards: shown, next: rest.length > shown.length && last !== undefined ? key(last) : null };
  }

  async donePage(
    project: BoardProjectId,
    page: { readonly since: string; readonly limit: number; readonly after?: DonePageCursor },
  ): Promise<TaskPage<DonePageCursor>> {
    const { after } = page;
    const key = (task: Task): DonePageCursor => ({ closedAt: MemoryBoardStore.touched(task), id: task.id });
    const rest = [...this.cards.values()]
      .filter(task => task.projectId === project && task.laneId === 'done' && task.dropped === null)
      .filter(task => taskVisibility(task) === 'public' && key(task).closedAt >= page.since)
      .sort((left, right) => key(right).closedAt.localeCompare(key(left).closedAt) || left.id.localeCompare(right.id))
      .filter(
        task =>
          after === undefined ||
          key(task).closedAt < after.closedAt ||
          (key(task).closedAt === after.closedAt && task.id > after.id),
      );
    const shown = rest.slice(0, page.limit);
    const last = shown.at(-1);
    return { cards: shown, next: rest.length > shown.length && last !== undefined ? key(last) : null };
  }

  async childPage(
    parent: TaskId,
    page: { readonly limit: number; readonly after?: TaskId; readonly gone?: boolean },
  ): Promise<TaskPage<TaskId>> {
    return this.byId(
      [...this.cards.values()].filter(
        task => (page.gone === true || task.dropped === null) && task.parent?.id === parent,
      ),
      page,
    );
  }

  async ferretPage(
    ferrets: readonly string[],
    page: { readonly limit: number; readonly after?: TaskId },
  ): Promise<TaskPage<TaskId>> {
    return this.byId(
      [...this.cards.values()].filter(
        task => ferrets.includes(task.owner) || (task.assignee !== null && ferrets.includes(task.assignee)),
      ),
      // the SQLite store never answers more than fifty
      { ...page, limit: Math.min(page.limit, 50) },
    );
  }

  async workAt(stages: readonly CardStage[]): Promise<readonly Task[]> {
    return [...this.cards.values()].filter(
      task => task.work !== undefined && stages.includes(task.work.stage) && task.dropped === null,
    );
  }

  async openIntents(): Promise<readonly Task[]> {
    return [...this.cards.values()].filter(
      task =>
        (task.work?.intent !== undefined && task.work.intent.outcome === undefined) ||
        (task.work?.helpers?.length ?? 0) > 0,
    );
  }

  async workHeldBy(ferrets: readonly string[]): Promise<readonly Task[]> {
    return [...new Set(ferrets)].flatMap(ferret => {
      const held = [...this.cards.values()]
        .filter(task => task.assignee === ferret && task.work !== undefined)
        .sort((left, right) => left.id.localeCompare(right.id))[0];
      return held === undefined ? [] : [held];
    });
  }

  private byId(tasks: readonly Task[], page: { readonly limit: number; readonly after?: TaskId }): TaskPage<TaskId> {
    const ordered = [...tasks].sort((left, right) => left.id.localeCompare(right.id));
    const rest =
      page.after === undefined ? ordered : ordered.filter(task => task.id.localeCompare(page.after ?? '') > 0);
    const shown = rest.slice(0, page.limit);
    const last = shown.at(-1);
    return { cards: shown, next: rest.length > shown.length && last !== undefined ? last.id : null };
  }

  async laneCounts(project: BoardProjectId): Promise<Readonly<Record<string, number>>> {
    const counts: Record<string, number> = {};
    for (const task of this.cards.values())
      if (task.projectId === project && taskVisibility(task) !== 'private' && task.dropped === null)
        counts[task.laneId] = (counts[task.laneId] ?? 0) + 1;
    return counts;
  }

  async droppedCounts(project: BoardProjectId): Promise<Readonly<Record<string, number>>> {
    const counts: Record<string, number> = {};
    for (const task of this.cards.values())
      if (task.projectId === project && taskVisibility(task) !== 'private' && task.dropped !== null)
        counts[task.laneId] = (counts[task.laneId] ?? 0) + 1;
    return counts;
  }

  async version(): Promise<number> {
    return this.feed.length;
  }

  async changesSince(since: number, limit: number): Promise<BoardChanges> {
    const rows = this.feed.slice(since, since + limit + 1);
    const newest = new Map<TaskId, boolean>();
    for (const row of rows.slice(0, limit)) newest.set(row.id, row.tombstone);
    const ids = [...newest.keys()];
    return {
      changed: ids.filter(id => newest.get(id) !== true),
      gone: ids.filter(id => newest.get(id) === true),
      reset: since < this.floor,
      version: this.feed.length,
      more: rows.length > limit,
    };
  }

  async answered(stamp: WriteStamp): Promise<TaskId | undefined> {
    const seen = this.requests.get(`${stamp.caller}/${stamp.requestId}`);
    if (seen === undefined) return undefined;
    if (seen.digest !== stamp.digest) throw new Error('request id reused for another request');
    return seen.id;
  }

  async replayed(stamp: WriteStamp): Promise<{ readonly answer: unknown } | undefined> {
    const seen = this.requests.get(`${stamp.caller}/${stamp.requestId}`);
    if (seen === undefined) return undefined;
    if (seen.digest !== stamp.digest) throw new Error('request id reused for another request');
    return { answer: seen.answer };
  }

  async requested(caller: string, requestId: string): Promise<boolean> {
    return this.requests.has(`${caller}/${requestId}`);
  }

  async create<T>(
    kind: TaskKind,
    make: (id: TaskId) => Promise<BoardWrite<T>>,
    stamp?: WriteStamp,
  ): Promise<BoardCreated<T>> {
    const seen = stamp === undefined ? undefined : await this.answered(stamp);
    if (seen !== undefined) return { id: seen, replayed: true, result: undefined };
    const id = await this.allocateId(kind);
    if (this.cards.has(id)) throw new BoardUnavailableError(`the counter issued ${id}, which a task already holds`);
    const decision = await make(id);
    if (decision.task === null) throw new Error('a create stored nothing');
    this.cards.set(id, decision.task);
    this.writes.push(decision.task);
    this.mark(id);
    if (stamp !== undefined) this.requests.set(`${stamp.caller}/${stamp.requestId}`, { digest: stamp.digest, id });
    return { id, replayed: false, result: decision.result };
  }

  async write<T>(
    id: TaskId,
    decide: (current: Task | undefined, reserved: readonly TaskId[]) => Promise<BoardWrite<T>>,
    stamp?: WriteStamp,
    options: WriteOptions = {},
    guard: WriteGuard = {},
  ): Promise<T> {
    if (stamp !== undefined && (await this.answered(stamp)) !== undefined) {
      stamp.onReplay?.();
      return undefined as T;
    }
    const reserved: TaskId[] = [];
    for (const kind of options.creates ?? []) reserved.push(await this.allocateId(kind));
    const decision = await decide(this.cards.get(id), reserved);
    const born = decision.created ?? [];
    if (born.length !== reserved.length || reserved.some((each, at) => born[at]?.id !== each))
      throw new BoardUnavailableError(`a write to ${id} did not create exactly the tasks it reserved`);
    if (decision.task !== null && guard.revision !== undefined && guard.revision !== this.feed.length)
      throw new BoardError('version-conflict', 'the board moved after the decision read it');
    if (stamp !== undefined)
      this.requests.set(`${stamp.caller}/${stamp.requestId}`, {
        digest: stamp.digest,
        id,
        answer: decision.answer,
      });
    if (decision.task !== null) {
      this.cards.set(id, decision.task);
      this.writes.push(decision.task);
      this.mark(id);
      for (const each of born) {
        this.cards.set(each.id, each);
        this.writes.push(each);
        this.mark(each.id);
      }
      guard.committed?.(this.feed.length);
    }
    return decision.result;
  }
}

/** The board a ferret works on (the first project unless told) and each project's repo order. */
export class FakeProjects implements ProjectBoards {
  constructor(
    private readonly projects: ReadonlyMap<string, BoardProjectId> = new Map(),
    /** Each project's repo order (`owner/name`, first merges first). */
    private readonly orders: ReadonlyMap<string, readonly string[]> = new Map(),
  ) {}

  async projectOf(ferret: string): Promise<BoardProjectId> {
    return this.projects.get(ferret) ?? PROJECT;
  }

  async repoOrder(projectId: BoardProjectId): Promise<readonly string[]> {
    return this.orders.get(projectId) ?? [];
  }
}

/** Lineage from a child → parent map. */
export class FakeParents implements FerretParents {
  constructor(private readonly parents: Readonly<Record<string, string>> = {}) {}

  async parentOf(ferret: string): Promise<string | undefined> {
    return this.parents[ferret];
  }
}

/** A session as the activity tests see it: alive, idle at its prompt and focused on nothing, unless told otherwise. */
export const liveSession = (id: string, overrides: Partial<FerretLiveness> = {}): FerretLiveness => ({
  id,
  status: 'idle',
  turnState: 'your-turn',
  focusCard: null,
  declaredWait: false,
  configRead: true,
  ...overrides,
});

/** A roster holding these sessions, plus any held ids that could not be read. */
export const rosterOf = (sessions: readonly FerretLiveness[], unreadable: readonly string[] = []): FerretRoster => ({
  held: new Set([...sessions.map(session => session.id), ...unreadable]),
  sessions: new Map(sessions.map(session => [session.id, session])),
});

/** The sessions the service tests name, every one alive and idle; counts its reads. */
export class FakeSessions implements FerretLivenessSource {
  reads = 0;

  constructor(
    public current: FerretRoster = rosterOf(
      ['lead', 'child', 'grandchild', 'stranger', 'worker'].map(id => liveSession(id)),
    ),
  ) {}

  async roster(): Promise<FerretRoster> {
    this.reads += 1;
    return this.current;
  }

  /** Every set of sessions a commit asked to hold, in order. */
  readonly holds: (readonly string[])[] = [];

  async settled<T>(ids: readonly string[], work: (fresh: FerretRoster) => Promise<T>): Promise<T> {
    this.holds.push(ids);
    return await work(this.current);
  }
}

export class FakeFocus implements FerretFocus {
  readonly focused = new Map<string, TaskRef>();
  readonly anchors = new Map<string, TaskRef>();
  readonly skips = new Map<string, BoardSkip>();

  constructor(
    private readonly sessions: ReadonlySet<string> = new Set(['lead', 'child', 'grandchild', 'stranger', 'worker']),
    private readonly failing = false,
  ) {}

  async setFocus(
    ferret: string,
    task: TaskRef,
    _title?: string,
    options: { readonly anchor?: boolean } = {},
  ): Promise<boolean> {
    if (this.failing) throw new Error('config is read-only');
    if (!this.sessions.has(ferret)) return false;
    this.focused.set(ferret, task);
    if (options.anchor === true) this.anchors.set(ferret, task);
    this.skips.delete(ferret);
    return true;
  }

  async focusOf(ferret: string): Promise<TaskRef | null> {
    return this.focused.get(ferret) ?? null;
  }

  async focusOfAll(): Promise<ReadonlyMap<string, TaskRef | null>> {
    return new Map(this.focused);
  }

  async anchorOf(ferret: string): Promise<TaskRef | null> {
    return this.anchors.get(ferret) ?? null;
  }

  async skip(ferret: string, skip: BoardSkip): Promise<boolean> {
    if (this.failing) throw new Error('config is read-only');
    if (!this.sessions.has(ferret)) return false;
    this.skips.set(ferret, skip);
    return true;
  }

  async skipOf(ferret: string): Promise<BoardSkip | null> {
    return this.skips.get(ferret) ?? null;
  }
}

class FakeChanges implements BoardChangeSink {
  readonly events: { readonly ferret: string; readonly event: BoardChangedEvent }[] = [];

  constructor(private readonly failing: unknown = undefined) {}

  async changed(ferret: string, event: BoardChangedEvent): Promise<void> {
    if (this.failing !== undefined) throw this.failing;
    this.events.push({ ferret, event });
  }
}

export interface ServiceWorld extends BoardServiceDependencies {
  readonly store: MemoryBoardStore;
  readonly focus: FakeFocus;
  readonly changes: FakeChanges;
  readonly warnings: string[];
  readonly sections: string[];
}

/** Every port the service takes, as a fake, with any of them swapped. */
export const world = (overrides: Partial<ServiceWorld> = {}): ServiceWorld => {
  const warnings: string[] = [];
  const sections: string[] = [];
  return {
    store: new MemoryBoardStore(),
    projects: new FakeProjects(),
    parents: new FakeParents({ child: 'lead', grandchild: 'child' }),
    names: NAMES,
    focus: new FakeFocus(),
    activity: new LivenessActivityDeriver({ sessions: new FakeSessions(), clock: { now: () => NOW } }),
    asks: NO_ASKS,
    changes: new FakeChanges(),
    clock: { now: () => NOW },
    diagnostics: { warn: message => warnings.push(message) },
    machineId: () => MACHINE,
    serial: {
      run: async (key, work) => {
        sections.push(key);
        return await work();
      },
    },
    warnings,
    sections,
    ...overrides,
  };
};

/** `child` and `grandchild` are helpers; `lead` (callsign `lizzette`) and `stranger` are leads. */
export const DIRECTORY: HelperDirectory = {
  leadOf: async ferret => ({ child: 'lead', grandchild: 'child' })[ferret],
  addressOf: async ferret => (ferret === 'lead' ? 'lizzette' : ferret),
};

/** A task as the view derives it: its display lane is its stored lane, and it wears no badge. */
export const withLane = <T extends { readonly laneId: WorkLaneId }>(
  task: T,
): T & { readonly lane: WorkLaneId; readonly badges: never[] } => ({
  ...task,
  lane: task.laneId,
  badges: [] as never[],
});

/**
 * The ports a `FindViews` takes beside the service's own: the review marks and the set of runs are REQUIRED there (a Find that forgot
 * them drew no "Built, not reviewed" chip and no Doing lane), so a test that builds one by hand says them. Here: no review is asked
 * (`off`) and no round runs.
 */
export const findPorts = <Ports extends object>(
  ports: Ports,
): Ports & {
  readonly reviews: {
    standing: () => Promise<{ kind: 'off' }>;
    snapshot: () => Promise<{ standing: () => Promise<{ kind: 'off' }> }>;
  };
  readonly rounds: { has: () => boolean };
} => {
  const standing = async () => ({ kind: 'off' as const });
  return { ...ports, reviews: { standing, snapshot: async () => ({ standing }) }, rounds: { has: () => false } };
};

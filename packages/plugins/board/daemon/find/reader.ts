/**
 * THE BOARD'S FIND (B3): a page of tasks, what changed since a version, and a task's history behind its window. Every
 * read is bounded by a page of at most 50 tasks; nothing here reads the board whole.
 *
 * - A LANE page walks the lane index in keyset batches and applies the query's filters to each batch's views. It asks
 *   for exactly as many rows as it still lacks and stops after {@link MAX_BATCHES} batches, so a filter that matches
 *   almost nothing is paid for at 4 batches a call (the page may then hold fewer than `limit` tasks and still name a
 *   `next`: a cursor is a position, never a promise of more).
 * - A CHILDREN or FERRETS page walks its index by id the same way.
 * - A DELTA reads the change feed after `since`, loads the cards it names (one primary-key read), keeps those in the
 *   query's scope and names the ones that left the board. More than {@link MAX_FIND_DELTA} changes, a cursor ahead of
 *   the counter or older than the feed keeps is a `reset`: the client reads its pages again.
 * - `version` is read BEFORE the rows, so a delta from it can never miss a write that landed while a page was read.
 */
import {
  type FindDelta,
  type FindPage,
  type FindQuery,
  type HistoryPage,
  type HistoryQuery,
  type Task,
  type TaskId,
  type TaskView,
  BoardQuerySchema,
  WORK_LANES,
  MAX_FIND_DELTA,
  type BoardProjectId,
} from '../../contract/index.ts';
import {
  BoardError,
  type BoardStore,
  type LanePageCursor,
  type LaneRef,
  inScope,
  isHeldReady,
  passesFilters,
  taskCategory,
  taskVisibility,
} from '../lib/board/index.ts';
import { decodeCursor, encodeCursor } from './cursor.ts';

/** Batches one page may scan before it answers what it has. */
export const MAX_BATCHES = 4;

export interface FindPorts {
  readonly store: Pick<
    BoardStore,
    'lanePage' | 'childPage' | 'ferretPage' | 'many' | 'version' | 'changesSince' | 'cardEvents'
  >;
  readonly viewsOf: (tasks: readonly Task[]) => Promise<readonly TaskView[]>;
  /** The tasks of a lane with something the owner has not read, the oldest first. */
  readonly unread: (lane: LaneRef) => Promise<readonly TaskId[]>;
}

/** The query's own filters, in the board query's spelling, so one definition of "in this state / this PR state" serves both. */
const boardQueryOf = (query: FindQuery, visibility: 'public' | 'all') =>
  BoardQuerySchema.parse({
    ...(query.project === undefined ? {} : { project: query.project }),
    ...(query.ferret === undefined ? {} : { ferret: query.ferret }),
    ...(query.kind === undefined ? {} : { kind: query.kind }),
    ...(query.prState === undefined ? {} : { prState: query.prState }),
    ...(query.activity === undefined ? {} : { activity: query.activity }),
    state: query.state,
    visibility: query.visibility ?? visibility,
    limit: 1,
  });

/** Whether a task is in the scope a delta (or a children/ferrets page) is about: project, parent, ferrets and visibility. */
const inFindScope = (query: FindQuery, task: Task, defaultVisibility: 'public' | 'all'): boolean => {
  if (isHeldReady(task)) return false;
  if (query.project !== undefined && task.projectId !== query.project) return false;
  if (query.parent !== undefined && task.parent?.id !== query.parent) return false;
  if (query.ferrets !== undefined && !query.ferrets.some(ferret => task.owner === ferret || task.assignee === ferret))
    return false;
  if (query.ferret !== undefined && task.owner !== query.ferret && task.assignee !== query.ferret) return false;
  const visibility = query.visibility ?? defaultVisibility;
  return visibility === 'all' || taskVisibility(task) === visibility;
};

export class FindReader {
  constructor(private readonly ports: FindPorts) {}

  async page(query: FindQuery): Promise<FindPage> {
    // The counter BEFORE the rows: a delta from this version cannot miss a write that landed while they were read.
    const version = await this.ports.store.version();
    if (query.lane !== undefined && query.project !== undefined) return await this.lanePage(query, version);
    return await this.idPage(query, version);
  }

  private async lanePage(query: FindQuery, version: number): Promise<FindPage> {
    const project = query.project as BoardProjectId;
    const lane = WORK_LANES.find(candidate => candidate.id === query.lane);
    if (lane === undefined)
      throw new BoardError('not-found', `there is no lane ${query.lane ?? ''} on the board of ${project}`);
    // A lane holds public tasks, or (a person asked to see them) private ones; never both in one page.
    if (query.visibility === 'all')
      throw new BoardError('invalid', 'a lane page is public or private tasks: ask for each one');
    const visibility = query.visibility ?? 'public';
    const filters = boardQueryOf(query, 'public');
    // What he has not read comes first, however far down the lane it stands: the list shows it under "Waits for you", which has no pages of its own.
    const kept: TaskView[] =
      query.cursor === undefined
        ? await this.unreadFirst({ project, category: lane.category, lane: lane.id, visibility }, filters)
        : [];
    const first = new Set(kept.map(view => view.id));
    const wanted = kept.length + query.limit;
    let after = decodeCursor(query, query.cursor) as LanePageCursor | undefined;
    let next: LanePageCursor | null = null;
    for (let batch = 0; batch < MAX_BATCHES && kept.length < wanted; batch += 1) {
      const rows = await this.ports.store.lanePage(
        { project, category: lane.category, lane: lane.id, visibility },
        { limit: wanted - kept.length, ...(after === undefined ? {} : { after }) },
      );
      const views = await this.ports.viewsOf(rows.cards);
      for (const view of views) {
        const scoped = { view, category: taskCategory(view) };
        if (!first.has(view.id) && inScope(filters, scoped) && passesFilters(filters, scoped)) kept.push(view);
      }
      next = rows.next;
      if (next === null) break;
      after = next;
    }
    return {
      v: 1,
      tasks: kept,
      next: next === null ? null : encodeCursor(query, next),
      version,
      category: lane.category,
    };
  }

  private async unreadFirst(lane: LaneRef, filters: ReturnType<typeof boardQueryOf>): Promise<TaskView[]> {
    const ids = await this.ports.unread(lane);
    if (ids.length === 0) return [];
    const views = await this.ports.viewsOf(await this.ports.store.many(ids));
    return views.filter(view => {
      const scoped = { view, category: taskCategory(view) };
      return inScope(filters, scoped) && passesFilters(filters, scoped);
    });
  }

  private async idPage(query: FindQuery, version: number): Promise<FindPage> {
    const filters = boardQueryOf(query, 'all');
    const kept: TaskView[] = [];
    let after = decodeCursor(query, query.cursor) as TaskId | undefined;
    let next: TaskId | null = null;
    for (let batch = 0; batch < MAX_BATCHES && kept.length < query.limit; batch += 1) {
      const wanted = { limit: query.limit - kept.length, ...(after === undefined ? {} : { after }) };
      const rows =
        query.parent !== undefined
          ? await this.ports.store.childPage(query.parent, wanted)
          : await this.ports.store.ferretPage(query.ferrets ?? [], wanted);
      const views = await this.ports.viewsOf(rows.cards);
      for (const view of views) {
        const scoped = { view, category: taskCategory(view) };
        if (inFindScope(query, view, 'all') && inScope(filters, scoped) && passesFilters(filters, scoped))
          kept.push(view);
      }
      next = rows.next;
      if (next === null) break;
      after = next;
    }
    return {
      v: 1,
      tasks: kept,
      next: next === null ? null : encodeCursor(query, next),
      version,
      category: null,
    };
  }

  /** What changed after `query.since`, in the query's scope. */
  async delta(query: FindQuery): Promise<FindDelta> {
    const since = query.since ?? 0;
    const changes = await this.ports.store.changesSince(since, MAX_FIND_DELTA);
    if (changes.reset || changes.more || since > changes.version)
      return { v: 1, tasks: [], gone: [], reset: true, version: changes.version };
    const found = await this.ports.store.many(changes.changed);
    const present = new Set(found.map(task => task.id));
    // A project's lanes are public tasks; a task's children and a ferret's tasks are every task they hold, steps included.
    const defaultVisibility = query.parent !== undefined || query.ferrets !== undefined ? 'all' : 'public';
    const inside = found.filter(task => inFindScope(query, task, defaultVisibility));
    // A task of this board that is no longer in the scope (made private, moved under another parent) leaves a client that held it.
    const left = found.filter(
      task => !inside.includes(task) && (query.project === undefined || task.projectId === query.project),
    );
    const views = await this.ports.viewsOf(inside);
    return {
      v: 1,
      tasks: [...views],
      // A card that left the board (archived), and one a change named that no longer reads (gone since).
      gone: [...changes.gone, ...changes.changed.filter(id => !present.has(id)), ...left.map(task => task.id)],
      reset: false,
      version: changes.version,
    };
  }

  /** A task's history behind its window, newest first. */
  async history(id: TaskId, query: HistoryQuery): Promise<HistoryPage> {
    const [known] = await this.ports.store.many([id]);
    if (known === undefined) throw new BoardError('not-found', `there is no task &${id} on this machine`);
    const page = await this.ports.store.cardEvents(id, {
      limit: query.limit,
      ...(query.before === undefined ? {} : { before: query.before }),
    });
    return { events: [...page.events], before: page.before };
  }
}

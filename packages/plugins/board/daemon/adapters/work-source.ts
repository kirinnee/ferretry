import { type Deadline, instantFromEpochMs, raceDeadline } from '@ferretry/std';
import type {
  RawWork,
  WorkSource,
  WorkSourceAnswer,
  WorkSourceSearch,
  WorkSourceTexts,
} from '@ferretry/plugin-conversation/contract';
import type { Task, LaneSet } from '../../contract/index.ts';
import type { LaneSets } from '../lib/board/index.ts';
import type { TaskCandidate, TaskHit, TaskTexts } from './store/task-search.ts';

/** What Board reads of itself to hand its tasks over: every task as stored, with the lanes of each board. */
export interface BoardTasks {
  snapshot(): Promise<{ readonly cards: readonly Task[]; readonly laneSets: LaneSets }>;
}

/** What Board's INDEXED search reads: the candidates of one search (their rows and indexed text), then their boards' lanes. */
export interface BoardSearch {
  find(request: {
    readonly q: string;
    readonly state: WorkSourceSearch['state'];
    readonly closedSince?: string;
    readonly olderOnly?: boolean;
    readonly named?: string;
    readonly project?: string;
    readonly topic?: string;
    readonly limit: number;
    readonly deadline: Deadline;
  }): Promise<{
    readonly rows: readonly TaskHit[];
    readonly more: boolean;
    readonly partial: boolean;
    readonly building?: true;
  }>;
  laneSets(projects: readonly string[]): Promise<LaneSets>;
  /** The indexed texts of these tasks WHOLE, for an answer's page. A task not in the answer could not be read in time or does not fit a read. */
  texts(ids: readonly string[], deadline: Deadline): Promise<ReadonlyMap<string, TaskTexts>>;
}

const joined = (texts: readonly (string | null | undefined)[]): string =>
  texts.filter((text): text is string => typeof text === 'string' && text.trim().length > 0).join('\n');

const instantMs = (at: string): number => {
  const ms = Date.parse(at);
  return Number.isFinite(ms) ? ms : 0;
};

/**
 * A task as work for the search (today's `cardDocument`). Old closed work is kept: the index decides what its window
 * hides, so a query can still ask for all of it. A task on a board whose lanes cannot be read stands as open under its
 * lane id: findable beats hidden.
 *
 * THE FIELDS ARE A WHITELIST, as they were: the text the owner already reads on the task. Nothing is indexed by walking
 * the task, so a field added to it later is not searchable until it is named here on purpose. Conversation scrubs every
 * text before it indexes or shows it.
 */
export const taskWork = (task: Task, laneSet: LaneSet | undefined): RawWork => {
  const lane = laneSet?.lanes.find(candidate => candidate.id === task.laneId);
  const state = task.dropped !== null ? 'dropped' : lane?.category === 'closed' ? 'closed' : 'open';
  const updatedAtMs = instantMs(task.dropped?.at ?? task.history.at(-1)?.at ?? task.createdAt);
  const notes = task.history.flatMap(event => (event.type === 'note' ? [event.text] : []));
  return {
    key: `card:${task.id}`,
    kind: 'card',
    updatedAtMs,
    identity: {
      kind: 'card',
      id: task.id,
      project: task.projectId,
      ferret: task.owner,
      title: task.title,
      state,
      standing: state === 'dropped' ? 'Dropped' : (lane?.name ?? task.laneId),
      updatedAt: instantFromEpochMs(updatedAtMs),
    },
    fields: [
      ['id', task.id],
      ['title', task.title],
      ['summary', task.summary],
      ['ask', joined([task.ask.text, ...task.clarifications.map(clarification => clarification.text)])],
      ['premise', task.premise],
      ['context', task.context],
      ['brief', task.brief],
      ['howToTest', task.howToTest],
      [
        'progress',
        joined(task.progress === undefined ? [] : [task.progress.now, task.progress.doneSoFar, task.progress.next]),
      ],
      ['note', joined(notes)],
    ],
  };
};

/**
 * A task the INDEX found, as work: what its row and indexed text say, with nothing hydrated (no history, no event windows). The
 * state is the row's own (`dropped`, the stored lane category: the very facts the index's `open` flag is made of), and the
 * update time is the row's `updated_at`: the one instant the search's window and its answer both use.
 */
export const candidateWork = (row: TaskCandidate, laneSet: LaneSet | undefined): RawWork => {
  const state = row.dropped === 1 ? 'dropped' : row.category === 'closed' ? 'closed' : 'open';
  const updatedAtMs = instantMs(row.updated_at);
  return {
    key: `card:${row.id}`,
    kind: 'card',
    updatedAtMs,
    identity: {
      kind: 'card',
      id: row.id,
      project: row.project,
      ferret: row.owner,
      title: row.title,
      state,
      standing: state === 'dropped' ? 'Dropped' : (laneSet?.lanes.find(lane => lane.id === row.lane)?.name ?? row.lane),
      updatedAt: instantFromEpochMs(updatedAtMs),
    },
    fields: [
      ['id', row.id],
      ['title', row.title],
      ['summary', row.summary],
      ['body', row.fbody],
      ['note', row.fnotes],
    ],
  };
};

/**
 * Board's tasks as a work source, handed to Conversation through `search.sources` so `fy search` and `search_work` find
 * them. The store hands back fresh task objects on every read, so a piece of work is kept as the same object while its
 * text and standing read the same: the search re-indexes by identity.
 */
export class BoardWorkSource implements WorkSource {
  readonly id = 'board';
  /** Read on every search: the store is in memory and the identity-stable works make the re-index cheap, so a task made a moment ago is found. */
  readonly cheap = true;
  readonly holds = 'card' as const;
  private readonly kept = new Map<string, { readonly signature: string; readonly work: RawWork }>();

  /**
   * The candidates of a search, from the full-text index and never by listing the board: the matching ids, then only those
   * tasks. Absent without an index: the source is then listed, as before.
   */
  readonly search: ((request: WorkSourceSearch) => Promise<WorkSourceAnswer>) | undefined;

  constructor(
    private readonly board: BoardTasks,
    indexed?: BoardSearch,
  ) {
    this.texts =
      indexed === undefined
        ? undefined
        : async request => {
            const read = await indexed.texts(request.ids, request.deadline);
            return new Map(
              [...read].map(([id, row]) => [
                id,
                [
                  ['body', row.fbody],
                  ['note', row.fnotes],
                ],
              ]),
            );
          };
    this.search =
      indexed === undefined
        ? undefined
        : async request => {
            const hits = await indexed.find({
              q: request.q,
              state: request.state,
              limit: request.limit,
              deadline: request.deadline,
              ...(request.closedSince === undefined ? {} : { closedSince: request.closedSince }),
              ...(request.olderOnly === true ? { olderOnly: true } : {}),
              ...(request.named === undefined ? {} : { named: request.named }),
              ...(request.project === undefined ? {} : { project: request.project }),
              ...(request.topic === undefined ? {} : { topic: request.topic }),
            });
            // The lane names say where a task stands; a board that cannot answer them in time still has its tasks found,
            // standing under the lane's id (as a task on a board with no lanes does).
            const laneSets = await raceDeadline(
              indexed.laneSets([...new Set(hits.rows.map(row => row.project))]),
              request.deadline,
              new Map() as LaneSets,
            );
            return {
              works: hits.rows.map(row => ({
                work: candidateWork(row, laneSets.get(row.project as never)),
                relevance: row.relevance,
                ...(row.named === true ? { named: true as const } : {}),
                ...(row.flong === 1 ? { long: true as const } : {}),
              })),
              more: hits.more,
              partial: hits.partial,
              ...(hits.building === true ? { building: true as const } : {}),
            };
          };
  }

  /** The long texts the candidates did not carry, whole, for the answer's page: absent without an index. */
  readonly texts: ((request: WorkSourceTexts) => Promise<ReadonlyMap<string, RawWork['fields']>>) | undefined;

  async list(): Promise<readonly RawWork[]> {
    const { cards: tasks, laneSets } = await this.board.snapshot();
    const present = new Set<string>();
    const works = tasks.map(task => {
      const work = taskWork(task, laneSets.get(task.projectId));
      const signature = JSON.stringify([work.identity, work.updatedAtMs, work.fields]);
      present.add(work.key);
      const before = this.kept.get(work.key);
      if (before?.signature === signature) return before.work;
      this.kept.set(work.key, { signature, work });
      return work;
    });
    for (const key of [...this.kept.keys()]) if (!present.has(key)) this.kept.delete(key);
    return works;
  }
}

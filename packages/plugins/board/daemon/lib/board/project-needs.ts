/**
 * WHAT WAITS ON THE OWNER IN ONE PROJECT, counted here and only shown by the app (`GET /v1/board/projects/:projectId/needs`).
 * Two parts, each over EVERYTHING, never a page: the tasks in the project's to-test lanes (the lanes whose category is
 * `verify`, read lane page by lane page), and the owner's open asks of this project's ferrets that no counted task stands for
 * (a task names its open asks, so an ask counts once). An ask waits on the owner when it is open, not snoozed, not resting
 * on its ferret and not a notice: that is Asks' own `in: me` list. A ferret belongs to the project the board resolves it to.
 *
 * Bounded: a lane is read at most {@link MAX_LANE_PAGES} pages deep (the board's own bound of 5,000 open public tasks), and
 * a count that hit the bound says nothing it did not read.
 */
import {
  FindQuerySchema,
  type BoardProjectId,
  type FindPage,
  type FindQuery,
  type LaneSet,
  type ProjectNeeds,
} from '../../../contract/index.ts';

/** Pages of one lane read at most: 100 pages of 50 are the board's design bound of public open tasks. */
export const MAX_LANE_PAGES = 100;
const PAGE = 50;

/** One open ask on the owner's turn: the ferret that raised it and its id. */
export interface OwnerAskRow {
  readonly ferret: string;
  readonly id: string;
}

export interface ProjectNeedsPorts {
  readonly laneSet: (project: BoardProjectId) => Promise<LaneSet | null>;
  readonly lanePage: (query: FindQuery) => Promise<FindPage>;
  /** Every ask waiting on the owner (Asks' `in: me`, notices left out). */
  readonly ownerAsks: () => Promise<readonly OwnerAskRow[]>;
  /** The board a ferret works on. */
  readonly projectOf: (ferret: string) => Promise<string>;
}

const keyOf = (ask: OwnerAskRow): string => `${ask.ferret}/${ask.id}`;

export class ProjectNeedsReader {
  constructor(private readonly ports: ProjectNeedsPorts) {}

  /** `mayReadAsks` false (the caller may not read the owner's asks): the tasks alone, and the answer says so. */
  async read(project: BoardProjectId, mayReadAsks: boolean): Promise<ProjectNeeds> {
    const waiting = await this.waitingTasks(project);
    const standing = new Set(
      waiting.flatMap(task => task.openAsks.map(ask => keyOf({ ferret: ask.ferret, id: ask.id }))),
    );
    const extra = mayReadAsks ? await this.extraAsks(project, standing) : [];
    const first = waiting[0];
    const only = extra[0];
    const goesTo: ProjectNeeds['goesTo'] =
      waiting.length + extra.length === 1 && first !== undefined
        ? { kind: 'task', id: first.id }
        : waiting.length + extra.length === 1 && only !== undefined
          ? { kind: 'ask', ferret: only.ferret, id: only.id }
          : extra.length > 0
            ? { kind: 'asks' }
            : { kind: 'tasks', ...(first === undefined ? {} : { lane: first.laneId }) };
    return { projectId: project, tasks: waiting.length, asks: extra.length, asksLeftOut: !mayReadAsks, goesTo };
  }

  private async waitingTasks(project: BoardProjectId) {
    const set = await this.ports.laneSet(project);
    const tasks = new Map<string, FindPage['tasks'][number]>();
    for (const lane of set?.lanes ?? []) {
      if (lane.category !== 'verify') continue;
      let cursor: string | undefined;
      for (let page = 0; page < MAX_LANE_PAGES; page += 1) {
        const read = await this.ports.lanePage(
          FindQuerySchema.parse({
            project,
            lane: lane.id,
            state: 'open',
            limit: PAGE,
            ...(cursor === undefined ? {} : { cursor }),
          }),
        );
        for (const task of read.tasks) tasks.set(task.id, task);
        if (read.next === null) break;
        cursor = read.next;
      }
    }
    return [...tasks.values()];
  }

  private async extraAsks(project: BoardProjectId, standing: ReadonlySet<string>): Promise<readonly OwnerAskRow[]> {
    const all = await this.ports.ownerAsks();
    const projects = new Map<string, Promise<string>>();
    const belongs = async (ferret: string): Promise<boolean> => {
      const known = projects.get(ferret) ?? this.ports.projectOf(ferret);
      projects.set(ferret, known);
      return (await known) === project;
    };
    const seen = new Set<string>();
    const kept: OwnerAskRow[] = [];
    for (const ask of all) {
      const key = keyOf(ask);
      if (ask.ferret === '' || standing.has(key) || seen.has(key)) continue;
      seen.add(key);
      if (await belongs(ask.ferret)) kept.push(ask);
    }
    return kept;
  }
}

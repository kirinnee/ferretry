/**
 * WHAT WAITS ON THE OWNER IN ONE PROJECT, counted here and only shown by the app (`GET /v1/board/projects/:projectId/needs`).
 * Two parts, kept apart so the app can add them up or show one alone:
 *
 *  - TASKS: the sum, over this project's lanes of category `verify` (its own lane set's and the fixed Work lanes the board
 *    reads, `lanesOfProject`), of the board's INDEXED lane counts less the snoozed tasks that read as Parked. Public tasks
 *    only, as the board shows them. No page of tasks is walked: the one task's id, when there is exactly one, is one page of
 *    one task from the lane that holds it.
 *  - ASKS: the owner's open asks (Asks' `in: me`, notices left out) on the boards of this project's ferrets, each once
 *    (`OwnerAsksByProject`: read once per Asks change, shared by every project). An ask a counted task stands for is not counted
 *    again: the way goes from the ask to its task (`TaskAskLinks.tasksOf`), and only those tasks are looked up.
 *
 * A read that cannot be complete (Asks, or the link between an ask and its task, could not be read in full) throws
 * {@link ProjectNeedsIncomplete}: a partial total is never given.
 */
import {
  FindQuerySchema,
  type AskRef,
  type BoardProjectId,
  type FindPage,
  type FindQuery,
  type LaneSet,
  type ProjectNeeds,
  type Task,
  type TaskId,
  lanesOfProject,
  workLaneOfTask,
} from '../../../contract/index.ts';
import { isParked } from '../work/view-facts.ts';
import { askKey } from './ask-links.ts';
import type { OwnerAsk } from './owner-asks.ts';
import { taskVisibility } from './visibility.ts';

/** The read could not be made in full; the app keeps the count it had and says it could not check. */
export class ProjectNeedsIncomplete extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = 'ProjectNeedsIncomplete';
  }
}

export interface ProjectNeedsPorts {
  readonly laneSet: (project: BoardProjectId) => Promise<LaneSet | null>;
  /** The board's indexed lane counts (public, not dropped), by stored lane. */
  readonly laneCounts: (project: BoardProjectId) => Promise<Readonly<Record<string, number>>>;
  /** Of those, how many are snoozed old tasks (read as Parked), by stored lane. */
  readonly snoozedCounts: (project: BoardProjectId) => Promise<Readonly<Record<string, number>>>;
  /** One page of a lane: used once, for the id of the single waiting task. */
  readonly lanePage: (query: FindQuery) => Promise<FindPage>;
  /** The owner's open asks on this project's ferrets' boards (shared by every project). Rejects when Asks cannot be read. */
  readonly ownerAsks: (project: BoardProjectId) => Promise<readonly OwnerAsk[]>;
  /** The tasks that carry each ask, by `askKey`; `undefined` when that read was incomplete. */
  readonly linkedTasks: (asks: readonly AskRef[]) => Promise<ReadonlyMap<string, readonly TaskId[]> | undefined>;
  /** The tasks by id: only the ones an ask links to. */
  readonly tasks: (ids: readonly TaskId[]) => Promise<readonly Task[]>;
  readonly nowMs: () => number;
}

export class ProjectNeedsReader {
  constructor(private readonly ports: ProjectNeedsPorts) {}

  /** `mayReadAsks` false (the caller may not read the owner's asks): the tasks alone, and the answer says so (`asks: null`). */
  async read(project: BoardProjectId, mayReadAsks: boolean): Promise<ProjectNeeds> {
    const waiting = await this.waitingTasks(project);
    const asks = mayReadAsks ? await this.waitingAsks(project, waiting.lanes) : null;
    return { projectId: project, tasks: waiting.answer, asks };
  }

  private async waitingTasks(project: BoardProjectId) {
    const { laneSet, counts, snoozed } = {
      laneSet: await this.ports.laneSet(project),
      counts: await this.ports.laneCounts(project),
      snoozed: await this.ports.snoozedCounts(project),
    };
    const lanes = lanesOfProject(laneSet).filter(lane => lane.category === 'verify');
    const held = lanes.map(lane => ({
      lane: lane.id,
      count: Math.max(0, (counts[lane.id] ?? 0) - (snoozed[lane.id] ?? 0)),
    }));
    const count = held.reduce((sum, each) => sum + each.count, 0);
    const first = held.find(each => each.count > 0)?.lane;
    const only = count === 1 && first !== undefined ? await this.onlyTask(project, first) : undefined;
    const answer: ProjectNeeds['tasks'] = {
      count,
      ...(only === undefined ? {} : { only }),
      ...(first === undefined ? {} : { lane: first }),
    };
    return { answer, lanes: new Set(lanes.map(lane => lane.id as string)) };
  }

  private async onlyTask(project: BoardProjectId, lane: string): Promise<TaskId | undefined> {
    const page = await this.ports.lanePage(FindQuerySchema.parse({ project, lane, state: 'open', limit: 1 }));
    return page.tasks[0]?.id;
  }

  private async waitingAsks(
    project: BoardProjectId,
    counted: ReadonlySet<string>,
  ): Promise<NonNullable<ProjectNeeds['asks']>> {
    const all = await this.ports.ownerAsks(project).catch((error: unknown) => {
      throw new ProjectNeedsIncomplete(
        `the owner's asks could not be read: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
    // An ask that no task could carry (it was raised by no ferret) stands alone; the others are looked up by the ask.
    const linkable = all.flatMap(ask => (ask.from === undefined ? [] : [{ ferret: ask.from, id: ask.id } as AskRef]));
    const links = linkable.length === 0 ? new Map<string, readonly TaskId[]>() : await this.ports.linkedTasks(linkable);
    if (links === undefined) throw new ProjectNeedsIncomplete('which tasks the asks belong to could not be read');
    const linkedIds = [...new Set([...links.values()].flat())];
    const standing = new Set<TaskId>(
      linkedIds.length === 0 || counted.size === 0
        ? []
        : (await this.ports.tasks(linkedIds))
            .filter(task => this.isCounted(task, project, counted))
            .map(task => task.id),
    );
    const kept = all.filter(
      ask =>
        ask.from === undefined ||
        !(links.get(askKey({ ferret: ask.from, id: ask.id } as AskRef)) ?? []).some(id => standing.has(id)),
    );
    const one = kept.length === 1 ? kept[0] : undefined;
    return {
      count: kept.length,
      ...(one === undefined ? {} : { only: { ferret: one.ferret, id: one.id } }),
    } as NonNullable<ProjectNeeds['asks']>;
  }

  /** Whether the lane counts counted this task: of this project, public, kept, in a to-test lane and not parked. */
  private isCounted(task: Task, project: BoardProjectId, counted: ReadonlySet<string>): boolean {
    if (task.projectId !== project || task.dropped !== null || taskVisibility(task) !== 'public') return false;
    const lane = workLaneOfTask(task) ?? task.laneId;
    if (!counted.has(lane)) return false;
    return task.work !== undefined || !isParked(task, new Date(this.ports.nowMs()).toISOString());
  }
}

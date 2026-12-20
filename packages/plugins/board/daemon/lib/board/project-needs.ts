/**
 * WHAT WAITS ON THE OWNER IN ONE PROJECT, counted here and only shown by the app (`GET /v1/board/projects/:projectId/needs`).
 * Two parts, kept apart so the app can add them up or show one alone:
 *
 *  - TASKS: the sum, over this project's lanes of category `verify` (its own lane set's and the fixed Work lanes the board
 *    reads, `lanesOfProject`), of the tasks that wait there: public, not dropped, not snoozed. The count, the one task's id and
 *    "is this task counted" are one rule in the store (`WaitingTasks`), each an indexed read of ids: no page of tasks is walked.
 *  - ASKS: the owner's open asks (Asks' `in: me`, notices left out) on the boards of this project's ferrets, each once
 *    (`OwnerAsksByProject`: read once per Asks change, shared by every project). An ask a counted task stands for is not counted
 *    again: the way goes from the ask to its task (`TaskAskLinks.tasksOf`), and the store says which of those it counted.
 *
 * A read that cannot be complete (Asks, or the link between an ask and its task, could not be read in full) throws
 * {@link ProjectNeedsIncomplete}: a partial total is never given.
 */
import {
  type AskRef,
  type BoardProjectId,
  type LaneSet,
  type ProjectNeeds,
  type TaskId,
  lanesOfProject,
} from '../../../contract/index.ts';
import { askKey } from './ask-links.ts';
import type { OwnerAsk } from './owner-asks.ts';

/** The read could not be made in full; the app keeps the count it had and says it could not check. */
export class ProjectNeedsIncomplete extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = 'ProjectNeedsIncomplete';
  }
}

export interface ProjectNeedsPorts {
  readonly laneSet: (project: BoardProjectId) => Promise<LaneSet | null>;
  /** How many tasks wait in each of these lanes. */
  readonly waitingIn: (project: BoardProjectId, lanes: readonly string[]) => Promise<Readonly<Record<string, number>>>;
  /** The id of one of them, asked for when there is exactly one. */
  readonly waitingOne: (project: BoardProjectId, lanes: readonly string[]) => Promise<TaskId | undefined>;
  /** Which of these tasks are among them: asked for the tasks an ask links to. */
  readonly waitingAmong: (
    project: BoardProjectId,
    lanes: readonly string[],
    ids: readonly TaskId[],
  ) => Promise<ReadonlySet<TaskId>>;
  /** The owner's open asks on this project's ferrets' boards (shared by every project). Rejects when Asks cannot be read. */
  readonly ownerAsks: (project: BoardProjectId) => Promise<readonly OwnerAsk[]>;
  /** The tasks that carry each ask, by `askKey`; `undefined` when that read was incomplete. */
  readonly linkedTasks: (asks: readonly AskRef[]) => Promise<ReadonlyMap<string, readonly TaskId[]> | undefined>;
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
    const lanes = lanesOfProject(await this.ports.laneSet(project)).flatMap(lane =>
      lane.category === 'verify' ? [lane.id as string] : [],
    );
    const counts = await this.ports.waitingIn(project, lanes);
    const held = lanes.map(lane => ({ lane, count: counts[lane] ?? 0 }));
    const count = held.reduce((sum, each) => sum + each.count, 0);
    const first = held.find(each => each.count > 0)?.lane;
    const only = count === 1 ? await this.ports.waitingOne(project, lanes) : undefined;
    const answer: ProjectNeeds['tasks'] = {
      count,
      ...(only === undefined ? {} : { only }),
      ...(first === undefined ? {} : { lane: first }),
    };
    return { answer, lanes };
  }

  private async waitingAsks(
    project: BoardProjectId,
    lanes: readonly string[],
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
    const standing =
      linkedIds.length === 0 ? new Set<TaskId>() : await this.ports.waitingAmong(project, lanes, linkedIds);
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
}

/**
 * THE PROJECTS A BOARD VIEW READ NO TASK OF. The merged board groups the tasks it was given, so a project whose shown lanes are all
 * empty is not in it. That is every other project of a phone standing on an empty lane, because a phone reads the one lane under its
 * strip: without this the strip itself was gone, and with the lane in the address a reload did not bring it back.
 */

import { type BoardProjectId, type BoardStateFilter, WORK_LANES } from '../../contract/index.ts';
import { type BoardFilters, type BoardMachineData, type BoardModel, compareTasks, laneKeyOf } from './board-model.ts';
import { showsCategory, workColumns } from './board-work-lanes.ts';
import type { DaemonId } from './machine.ts';

/** One machine as the page knows it: the projects it listed, and what was read of its lanes. */
export interface KnownMachine {
  readonly daemonId: DaemonId;
  readonly name: string;
  /** The projects of a machine that has answered, in its order; `null` until then, so nothing is claimed about them. */
  readonly listed: readonly BoardProjectId[] | null;
  /** The machine's lanes: their numbers, which were read and which have another page; `null` before anything is known. */
  readonly lanes: Pick<BoardMachineData, 'laneCounts' | 'moreLanes' | 'readLanes'> | null;
}

/** The counted lanes the state filter shows and that hold a task. The machine's numbers leave dropped tasks out. */
const held = (counts: ReadonlyMap<string, number> | undefined, state: BoardStateFilter): ReadonlyMap<string, number> =>
  new Map(
    state === 'dropped'
      ? []
      : WORK_LANES.filter(lane => showsCategory(state, lane.category))
          .map(lane => [lane.id, counts?.get(lane.id) ?? 0] as const)
          .filter(([, count]) => count > 0),
  );

/**
 * `model` with a group for every project the machines are known to have. On a phone (`oneLane`) a lane that was not read carries the
 * machine's own number, a machine that is away adds the projects its kept numbers name, and the projects stand in one order whichever
 * lane is read. On a desktop every lane that holds a task is read, so an added project is an empty one.
 */
export const withKnownProjects = (
  model: BoardModel,
  machines: readonly KnownMachine[],
  filters: Pick<BoardFilters, 'machine' | 'project' | 'state'>,
  oneLane: boolean,
): BoardModel => {
  const groups = [...model.groups];
  const rank = new Map<string, number>();
  for (const { daemonId, name, listed, lanes } of machines) {
    if (filters.machine !== null && filters.machine !== daemonId) continue;
    const counted = oneLane
      ? [...(lanes?.laneCounts ?? [])].filter(([, counts]) => held(counts, filters.state).size > 0).map(([id]) => id)
      : [];
    for (const projectId of new Set([...(listed ?? []), ...counted])) {
      if (filters.project !== null && filters.project !== projectId) continue;
      const key = JSON.stringify([daemonId, projectId]);
      rank.set(key, rank.size);
      if (groups.some(group => group.key === key)) continue;
      groups.push({
        key,
        daemonId,
        machine: name,
        projectId,
        lanes: workColumns(
          [],
          {
            counts: oneLane ? held(lanes?.laneCounts.get(projectId), filters.state) : undefined,
            hasMore: lane => oneLane && lanes?.moreLanes.has(laneKeyOf(projectId, lane)) === true,
            read: lane => lanes?.readLanes?.has(laneKeyOf(projectId, lane)) === true,
          },
          compareTasks,
        ),
      });
    }
  }
  if (oneLane) groups.sort((a, b) => (rank.get(a.key) ?? rank.size) - (rank.get(b.key) ?? rank.size));
  return { ...model, groups };
};

/** Adapt a counterfactual active graph to W3's published train mapper and rule. No train rule is defined here. */
import type { Task, TaskId } from '../../../contract/index.ts';
import type { WorkJoinInvalidation } from '../../../contract/work-join.ts';
import { DEFAULT_TRAIN_CAP } from '../../../contract/work-trains.ts';
import type { JoinTask, JoinTrains } from './join.ts';
import { BoardIndex } from '../board/graph.ts';
import { composeTrains } from './trains.ts';
import { trainGroupsOf, type TrainBoard } from './trains-read.ts';
import { deriveUnits, unitTasksOf } from './units.ts';

/** Preserve an existing dependency's kind when a replacement redirects it; a new file wait uses the clash queue's shipped hold. */
const dependencyOf = (
  task: Task,
  on: TaskId,
  replaces: readonly WorkJoinInvalidation[],
  index: BoardIndex,
): Task['dependsOn'][number] => {
  const original = task.dependsOn.find(
    dependency =>
      index.isLocal(dependency.task) &&
      (dependency.task.id === on || replaces.some(mark => mark.task === dependency.task.id && mark.by === on)),
  );
  return original === undefined
    ? { task: { id: on }, until: 'shipped' }
    : { ...original, task: { ...original.task, id: on } };
};

export const joinTrainsOf = (board: TrainBoard): JoinTrains => ({
  positions: (graph, replaces) => {
    const { index } = board;
    const source = index.cards;
    const eligible = new Set(
      deriveUnits(unitTasksOf(source.filter(task => task.dropped === null))).flatMap(unit => unit.tasks),
    );
    const byId = new Map<TaskId, JoinTask>(graph.map(task => [task.id, task]));
    // Keep stored waits and their waivers: W3 owns live status and W2's planning-size calculation.
    // Non-unit rows remain as blocker facts; incoming/invalidated unit members absent from this graph do not ride.
    const projected = source.flatMap(task => {
      const member = byId.get(task.id);
      return member === undefined
        ? eligible.has(task.id)
          ? []
          : [task]
        : [
            {
              ...task,
              dependsOn: [
                ...member.waitsOn.map(on => dependencyOf(task, on, replaces, index)),
                ...task.dependsOn.filter(dependency => !index.isLocal(dependency.task)),
              ],
            },
          ];
    });
    const plan = composeTrains(
      trainGroupsOf({ ...board, index: new BoardIndex(projected, index.machineId) }),
      DEFAULT_TRAIN_CAP,
    );
    return new Map(plan.trains.flatMap(train => train.groups.map(group => [group.group, train.id] as const)));
  },
});

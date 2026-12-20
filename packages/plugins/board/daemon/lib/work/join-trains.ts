/** Adapt a counterfactual active graph to W3's published train mapper and rule. No train rule is defined here. */
import type { Task, TaskId } from '../../../contract/index.ts';
import type { WorkJoinInvalidation } from '../../../contract/work-join.ts';
import { DEFAULT_TRAIN_CAP } from '../../../contract/work-trains.ts';
import type { JoinTask, JoinTrains } from './join.ts';
import { BoardIndex } from '../board/graph.ts';
import { composeTrains } from './trains.ts';
import { trainUnitsOf } from './trains-read.ts';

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

export const joinTrainsOf = (source: readonly Task[]): JoinTrains => ({
  positions: (graph, units, replaces) => {
    const index = new BoardIndex(source, source[0]?.machineId ?? '');
    const byId = new Map<TaskId, JoinTask>(graph.map(task => [task.id, task]));
    // W2 has already grouped every stored wait. W3 receives only active edges in this preview, with original kinds preserved.
    const projected = source.map(task => {
      const member = byId.get(task.id);
      return member === undefined
        ? task
        : { ...task, dependsOn: member.orderedBy.map(on => dependencyOf(task, on, replaces, index)) };
    });
    const plan = composeTrains(trainUnitsOf(units, projected, source[0]?.machineId ?? ''), DEFAULT_TRAIN_CAP);
    return new Map(plan.trains.flatMap(train => train.units.map(unit => [unit.unit, train.id] as const)));
  },
});

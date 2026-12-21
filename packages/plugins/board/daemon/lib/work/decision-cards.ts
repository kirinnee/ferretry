/**
 * The owner's open decisions, ranked by what they free and joined to the agendas that ask them (Work wiring E7b). Pure.
 *
 * Part B's `rankOwnerDecisions` is CALLED, never copied: this file only maps the stored tasks to the few facts it reads
 * (`SchedulerCard`) and joins its answer to the agenda each decision is asked in. The ranking is computed on every read and stored
 * nowhere (D10), so a freed task leaves the list in the read that follows.
 *
 * What a decision is: an open block of kind `decision` or `approval` on a task. When an OPEN agenda names that task (its links) the
 * block is that agenda's (`ask:<agenda>`, B7), so one agenda gating several tasks is one decision whose weight is everything it frees;
 * a block no agenda names stands alone (`<task>:<kind>`), asked nowhere yet. A task named by several open agendas belongs to the lowest.
 */
import { InstantSchema } from '@ferretry/std';
import {
  type RankedDecisionView,
  type Task,
  type TaskId,
  kindOfUntil,
  openNonCardBlocks,
} from '../../../contract/index.ts';
import { type BoardIndex, type LaneSets, dependencyStatus, taskCategory } from '../board/graph.ts';
import { isOwnerDecision } from './blocks.ts';
import { rankOwnerDecisions } from './decisions.ts';
import { freedEventOf } from './open.ts';
import type { SchedulerBlock, SchedulerCard, SchedulerState } from './types.ts';
import { effectiveTopicOf } from './view-facts.ts';

/** An open agenda as the join reads it: where it stands in Asks and the tasks it names. */
export interface OpenAgenda {
  readonly id: string;
  readonly title: string;
  readonly topic: string;
  readonly urgency: number;
  readonly at: string;
  readonly tasks: readonly TaskId[];
}

const STATE_OF_STAGE: Readonly<Record<string, SchedulerState>> = {
  triage: 'triage',
  discovery: 'discovery',
  spec: 'spec',
  plans: 'ready',
  work: 'running',
  built: 'built',
  proven: 'proving',
  done: 'done',
  parked: 'parked',
  stalled: 'stalled',
  failed: 'failed',
  superseded: 'superseded',
  dropped: 'dropped',
};

/**
 * What the ranking reads of a task's standing: whether it is FINISHED (done, superseded, dropped, or a legacy task in a closed lane).
 * The scheduler's full mapping (E5) owns the other states; ranking looks at nothing else.
 */
const stateOf = (task: Task, laneSets: LaneSets): SchedulerState => {
  if (task.dropped !== null) return 'dropped';
  if (task.work !== undefined) return STATE_OF_STAGE[task.work.stage] ?? 'ready';
  return taskCategory(task, laneSets) === 'closed' ? 'done' : 'ready';
};

const instantOr = (text: string | undefined) => {
  const parsed = InstantSchema.safeParse(text);
  return parsed.success ? parsed.data : null;
};

export const decisionCardsOf = (
  tasks: readonly Task[],
  index: BoardIndex,
  laneSets: LaneSets,
  agendas: readonly OpenAgenda[],
): readonly SchedulerCard[] => {
  const askOf = new Map<TaskId, string>();
  for (const agenda of [...agendas].sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1))))
    for (const id of agenda.tasks) if (!askOf.has(id)) askOf.set(id, agenda.id);
  return tasks.map((task): SchedulerCard => {
    const edges = task.dependsOn
      .filter(dependency => index.isLocal(dependency.task))
      .map(
        (dependency): SchedulerBlock => ({
          kind: kindOfUntil(dependency.until),
          on: dependency.task.id,
          freedBy: freedEventOf(dependency.until, dependency.freedBy),
          open: dependencyStatus(dependency, index, laneSets) !== 'freed',
        }),
      );
    const ask = askOf.get(task.id);
    const world = openNonCardBlocks(task).map(
      (block): SchedulerBlock => ({
        kind: block.kind,
        on:
          ask !== undefined && isOwnerDecision({ kind: block.kind, on: null, freedBy: block.freedBy, open: true })
            ? `ask:${ask}`
            : null,
        freedBy: block.freedBy,
        open: true,
      }),
    );
    return {
      id: task.id,
      parent: task.parent !== null && index.isLocal(task.parent) ? task.parent.id : null,
      project: task.projectId,
      priority: task.work?.priority ?? null,
      emergency: task.work?.emergency === true,
      state: stateOf(task, laneSets),
      leaf: index.children(task.id).length === 0,
      deadline: instantOr(task.work?.deadline),
      blocks: [...edges, ...world],
      createdAt: InstantSchema.parse(task.createdAt),
    };
  });
};

/** The ranked decisions of these tasks, each joined to its agenda, optionally narrowed to the ones that are on a topic. */
export const rankDecisions = (input: {
  readonly tasks: readonly Task[];
  readonly index: BoardIndex;
  readonly laneSets: LaneSets;
  readonly agendas: readonly OpenAgenda[];
  /** Keep only the decisions that block a task of this topic, or are asked on it. */
  readonly topic?: string | undefined;
}): readonly RankedDecisionView[] => {
  const { tasks, index, laneSets, agendas, topic } = input;
  const byAgenda = new Map(agendas.map(agenda => [`ask:${agenda.id}`, agenda]));
  const ranked = rankOwnerDecisions(decisionCardsOf(tasks, index, laneSets, agendas));
  const views = ranked.map((decision): RankedDecisionView => {
    const agenda = byAgenda.get(decision.key);
    return {
      key: decision.key,
      kind: decision.kind,
      ask:
        agenda === undefined
          ? null
          : { id: agenda.id, title: agenda.title, topic: agenda.topic, urgency: agenda.urgency, at: agenda.at },
      blocked: [...decision.blockedCards],
      frees: [...decision.frees],
      weight: decision.weight,
    };
  });
  if (topic === undefined) return views;
  return views.filter(
    view =>
      view.ask?.topic === topic ||
      view.blocked.some(id => {
        const task = index.get({ id });
        return task !== undefined && effectiveTopicOf(task, index)?.id === topic;
      }),
  );
};

/**
 * The trains read (Work wiring W3): one snapshot of the open board, handed through the board's OWN rules for what merges together,
 * what waits for what and what is stacked on what, and then through the train rule (`trains.ts`), as the route answers it. A read: it
 * writes nothing, so looking at the trains never changes them.
 *
 * Where each fact comes from (nothing here re-derives merge readiness):
 * - WHAT MERGES TOGETHER is the merge gate's unit (`mergeGateOf`: every task that links the PR and the tasks that ship in it, by the
 *   shipping-unit identities), joined across PRs that share a task. A pull request is in exactly one group, so it is on one train.
 * - WHAT WAITS FOR WHAT is the gate's live waits (`dependencyStatus` with the project's REAL lane sets, so a legacy blocker in a
 *   closed lane frees its wait) plus E23's stack resolution (`stackedOn`/`stackChange`, with its waiver and refusal rules) for a
 *   stack the keeper has not written a row for yet. A prerequisite is put AHEAD of a waiter only when merging it supplies the event
 *   that frees the wait (`built` or `merged`); any other wait (a decision, a release, a proof) is an open wait and holds the group.
 * - W2's work units stay the PLANNING grouping (one agent, one branch): here they only say when a unit is too big for one train.
 */
import { type CardStage, type Task, type TaskId, type TaskRef, factsOf, kindOfUntil } from '../../../contract/index.ts';
import {
  DEFAULT_TRAIN_CAP,
  type WorkMergeId,
  type WorkTrainsReport,
  workMergeIdOf,
} from '../../../contract/work-trains.ts';
import { mergeGateOf } from '../board/merge-gate.ts';
import { BoardIndex, type LaneSets } from '../board/graph.ts';
import type { BoardStore, LaneSetSource } from '../board/ports.ts';
import { openWorking } from '../board/working-index.ts';
import { freedEventOf } from './open.ts';
import { stackChange, stackedOn } from './stack.ts';
import { composeTrains, type GroupWait, type TrainGroup } from './trains.ts';
import { deriveUnits, unitTasksOf } from './units.ts';

/** The wait kind E23 writes for a stack (spelled in `stack.ts` as `STACK_KIND`; its event is `merged`). */
const STACK_KIND = 'stack-after';

/** The events a merge supplies: the task is built (a ship wait), or its change has merged (a stack or a conflict). */
const MERGE_EVENTS: ReadonlySet<string> = new Set(['built', 'merged']);

/** The stage a task has to be at to merge: it is being made. */
const MERGE_STAGE: CardStage = 'work';

/** A pull request URL of a task that is still open. */
const openPrs = (task: Task): readonly string[] => task.links.prs.filter(pr => pr.state === 'open').map(pr => pr.url);

/**
 * Whether a task is ready to merge: it is being made (stage `work`) and every open pull request it links is finished (not a draft)
 * with passing checks; and it links at least one. A task with no open pull request, a draft or red checks is still being built.
 */
export const isReadyToMerge = (task: Task): boolean => {
  const open = task.links.prs.filter(pr => pr.state === 'open');
  return task.work?.stage === MERGE_STAGE && open.length > 0 && open.every(pr => !pr.draft && pr.checks === 'passing');
};

/** `F12` before `F100`: by number, then by kind letter. */
const compareIds = (a: TaskId, b: TaskId): number => {
  const byNumber = Number(a.slice(1)) - Number(b.slice(1));
  if (byNumber !== 0) return byNumber;
  return a < b ? -1 : a > b ? 1 : 0;
};

/** Union-find over task ids (the root is any member; groups are read back by root). */
class Joined {
  private readonly parent = new Map<TaskId, TaskId>();

  root(id: TaskId): TaskId {
    let at = id;
    for (let next = this.parent.get(at); next !== undefined && next !== at; next = this.parent.get(at)) at = next;
    this.parent.set(id, at);
    return at;
  }

  join(a: TaskId, b: TaskId): void {
    const [left, right] = [this.root(a), this.root(b)];
    if (left !== right) this.parent.set(right, left);
  }
}

/** What the read needs of the board: one snapshot, already read. */
export interface TrainBoard {
  readonly index: BoardIndex;
  readonly laneSets: LaneSets;
  /** Tasks the daemon could not read (the gate names them: any might link a PR). */
  readonly unreadable: readonly string[];
}

/** A wait of a task of a group, before it is placed: on a task, and the event that frees it. */
interface Wanted {
  readonly task: TaskId;
  readonly on: TaskRef;
  readonly until: string;
  readonly event: string;
}

/**
 * The merge groups of the board and what each waits for. Pure over one snapshot.
 */
export function trainGroupsOf(board: TrainBoard): readonly TrainGroup[] {
  const { index } = board;
  const live = index.cards.filter(task => task.dropped === null);
  const urls = [...new Set(live.flatMap(openPrs))];
  const gates = urls.flatMap(url => {
    const gate = mergeGateOf(url, board);
    return gate === null ? [] : [gate];
  });
  const joined = new Joined();
  const inGate = new Set<TaskId>();
  for (const { unit } of gates) {
    for (const member of unit) {
      inGate.add(member.id);
      joined.join((unit[0] as TaskRef).id, member.id);
    }
  }
  const members = new Map<TaskId, Task[]>();
  for (const task of live) {
    if (!inGate.has(task.id)) continue;
    const root = joined.root(task.id);
    members.set(root, [...(members.get(root) ?? []), task]);
  }
  const groupOf = new Map<TaskId, WorkMergeId>();
  const named = [...members.values()].map(tasks => {
    const sorted = [...tasks].sort((a, b) => compareIds(a.id, b.id));
    const id = workMergeIdOf((sorted[0] as Task).id);
    for (const task of sorted) groupOf.set(task.id, id);
    return { id, tasks: sorted };
  });
  // W2's work units, only to say when one is too big for a train: the pull requests its tasks carry.
  const unitPrs = new Map<TaskId, number>();
  for (const unit of deriveUnits(unitTasksOf(index.cards))) {
    const prs = new Set(unit.tasks.flatMap(id => openPrs(index.get({ id }) as Task)));
    for (const id of unit.tasks) unitPrs.set(id, prs.size);
  }
  return named.map(({ id, tasks }) => {
    const ids = new Set(tasks.map(task => task.id));
    const prs = [...new Set(tasks.flatMap(openPrs))];
    const wanted: Wanted[] = [];
    for (const gate of gates.filter(each => each.unit.some(member => ids.has(member.id)))) {
      for (const wait of gate.waits) {
        const dependency = index.get(wait.card)?.dependsOn.find(each => each.task.id === wait.on.id);
        wanted.push({
          task: wait.card.id,
          on: wait.on,
          until: wait.until,
          event: freedEventOf(wait.until, dependency?.freedBy),
        });
      }
    }
    // A stack the keeper has not written a row for yet: the board's own resolution (waived and refused stacks are left out).
    for (const task of tasks) {
      if (task.work?.kind !== 'make' || task.work.stage === 'done') continue;
      const found = stackedOn(task, index);
      if (!found.ok) continue;
      for (const target of stackChange(task, found, index, factsOf(task).released).add)
        wanted.push({ task: task.id, on: target.on, until: STACK_KIND, event: 'merged' });
    }
    const waits = new Map<WorkMergeId, GroupWait>();
    const openWaits: { task: TaskId; on: TaskId }[] = [];
    for (const wait of wanted) {
      const target = index.isLocal(wait.on) ? groupOf.get(wait.on.id) : undefined;
      if (target === id) continue;
      if (target === undefined || !MERGE_EVENTS.has(wait.event)) {
        if (!openWaits.some(each => each.task === wait.task && each.on === wait.on.id))
          openWaits.push({ task: wait.task, on: wait.on.id });
        continue;
      }
      const stack = kindOfUntil(wait.until) === STACK_KIND && (waits.get(target)?.stack ?? true);
      waits.set(target, { on: target, stack });
    }
    return {
      id,
      project: (tasks[0] as Task).projectId,
      tasks: tasks.map(task => task.id),
      prs,
      files: tasks.flatMap(task => task.files),
      building: tasks.filter(task => openPrs(task).length > 0 && !isReadyToMerge(task)).map(task => task.id),
      openWaits,
      unitPrs: Math.max(0, ...tasks.map(task => unitPrs.get(task.id) ?? 0)),
      waits: [...waits.values()],
    };
  });
}

export interface WorkTrainsPorts {
  /** The open board's tasks and the ones they name (the merge gate's own read). */
  readonly store: Pick<BoardStore, 'read' | 'many' | 'childrenOf' | 'get'>;
  /** Each project's REAL lane set: a legacy blocker's status is read through it. */
  readonly lanes: Pick<LaneSetSource, 'laneSet'>;
  /** This machine's id (a wait on a task of another machine is no wait of a train). */
  readonly machineId: () => string | undefined;
  /** The injected clock's instant. */
  readonly now: () => string;
}

export class WorkTrainsRead {
  constructor(
    private readonly ports: WorkTrainsPorts,
    private readonly cap: number = DEFAULT_TRAIN_CAP,
  ) {}

  async read(): Promise<WorkTrainsReport> {
    const snapshot = await openWorking(this.ports.store);
    // A listing carries a spec as a summary; the stack rule reads its text (`Repos`), so the tasks that can be stacked are read in full.
    const full = new Map(
      (
        await Promise.all(
          snapshot.cards
            .filter(task => task.work?.kind === 'make' && task.dropped === null && openPrs(task).length > 0)
            .map(async task => await this.ports.store.get(task.id)),
        )
      ).flatMap(task => (task === undefined ? [] : [[task.id, task] as const])),
    );
    const cards = snapshot.cards.map(task => full.get(task.id) ?? task);
    const projects = [...new Set(cards.map(task => task.projectId))];
    const found = await Promise.all(
      projects.map(async project => [project, await this.ports.lanes.laneSet(project)] as const),
    );
    const laneSets: LaneSets = new Map(found.flatMap(([project, lanes]) => (lanes === null ? [] : [[project, lanes]])));
    const index = new BoardIndex(cards, this.ports.machineId() ?? cards[0]?.machineId ?? '');
    const unreadable = snapshot.quarantined.map(task => task.id);
    const plan = composeTrains(trainGroupsOf({ index, laneSets, unreadable }), this.cap);
    return { at: this.ports.now(), cap: this.cap, trains: [...plan.trains], held: [...plan.held] };
  }
}

/**
 * A task write tells Asks which topics it may have put to work (the Work model: a topic is archived ONLY IF no task or watch still
 * runs on it, so work that arrives on an archived topic must open it again). The rule is one, not a list of transitions: every write
 * that changes what makes a task count (its stage or lane, its parent, its topic, whether it is dropped, its proof) touches the topic
 * the task was on BEFORE and the one it is on AFTER, by the ask id of each. A touch is cheap, and a no-op unless that topic is archived
 * and still has something running (Asks decides: `TopicsService.touch`). A failure is told to the diagnostics and never fails a write
 * that already committed.
 */
import type { Task, TaskId } from '../../../contract/index.ts';
import { BoardIndex } from '../../lib/board/graph.ts';
import type { BoardDiagnostics } from '../../lib/board/index.ts';
import { effectiveTopicOf } from '../../lib/work/view-facts.ts';
import { ownTopic, parentKey, type WorkTree } from './work-tree.ts';

export interface TopicWakeDeps {
  /** Asks' `touchTopic`, by the ask id of the topic; absent when Asks has no topics to wake. */
  readonly attached: ((topicAskId: string) => Promise<void>) | undefined;
  readonly diagnostics: BoardDiagnostics;
  readonly machineId: () => string | undefined;
  readonly tree: Pick<WorkTree, 'walkUp'>;
  readonly many: (ids: readonly TaskId[]) => Promise<readonly Task[]>;
  readonly get: (id: TaskId) => Promise<Task | undefined>;
}

/** What makes a task count as running on its topic: when this moves, the topic is touched. */
const activityOf = (task: Task | undefined): string =>
  JSON.stringify(
    task === undefined
      ? null
      : [
          task.laneId,
          task.work?.stage ?? null,
          task.dropped !== null,
          parentKey(task),
          ownTopic(task),
          task.work?.proof ?? null,
        ],
  );

export class TopicWake {
  constructor(private readonly deps: TopicWakeDeps) {}

  /** `task` was just written over `before` (undefined for a new one): touch the topics of both when what counts moved. */
  async written(task: Task, before: Task | undefined): Promise<void> {
    if (activityOf(task) !== activityOf(before)) await this.touch(async () => [before, task]);
  }

  /** A watch started on this stored card (Loops): touch the topic it hangs on, whatever lane the card is in. */
  async ofCard(id: TaskId): Promise<void> {
    await this.touch(async () => [await this.deps.get(id)]);
  }

  private async touch(find: () => Promise<readonly (Task | undefined)[]>): Promise<void> {
    const { attached, diagnostics } = this.deps;
    if (attached === undefined) return;
    try {
      const topics = new Set<string>();
      for (const task of await find()) {
        if (task === undefined) continue;
        const seen = new Map<TaskId, Task>([[task.id, task]]);
        await this.deps.tree.walkUp(task, seen, this.deps.many);
        const topic = effectiveTopicOf(task, new BoardIndex([...seen.values()], this.deps.machineId() ?? ''));
        if (topic !== null) topics.add(topic.id);
      }
      for (const topic of topics) await attached(topic);
    } catch (error) {
      diagnostics.warn(`the board could not wake a task's topic: ${String(error)}`);
    }
  }
}

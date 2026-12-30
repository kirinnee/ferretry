/**
 * Topics on the board (Work wiring E7b): a topic's tree and live to-do list, a split that moves top tasks onto a new topic, and the
 * owner's decisions ranked by what they free. A topic is E7a's object in Asks; the board owns only the tasks that hang on it, so every
 * read here draws from those tasks and from Asks on the spot, and nothing is stored beside them.
 *
 * Authority: reading is the route's (`fleet`). A SPLIT is the owner's, or the topic's lead's with the owner's yes (`splitRefusal`).
 * A move writes each task through the store's own read-decide-write (its serial section), so two moves cannot both claim a task,
 * and a retried split finds the tasks already moved and moves nothing twice.
 */
import type { AgendaRead, TopicRead } from '@ferretry/core-asks/contract/v2';
import { askReference as ask, topicReference } from '@ferretry/core-asks/contract/v2';
import {
  type BoardChangedEvent,
  type BoardProjectId,
  type DecisionsResponse,
  type Task,
  type TaskId,
  type TopicMoveRequest,
  type TopicMoveResponse,
  type TopicTreeResponse,
  MAX_TOPIC_TASKS,
  formatTaskRef,
  movedOnNote,
} from '../../../contract/index.ts';
import type { BoardCaller } from '../board/authority.ts';
import { BoardError } from '../board/errors.ts';
import { BoardIndex } from '../board/graph.ts';
import type { BoardStore, FerretNames } from '../board/ports.ts';
import { actorOf } from '../board/service.ts';
import { withEvent } from '../board/task-actions.ts';
import { type OpenAgenda, rankDecisions } from './decision-cards.ts';
import { splitRefusal } from './split-rules.ts';
import { drawTopic } from './topic-tree.ts';

/** What the board reads of Asks' two objects. */
export interface TopicsAsks {
  /** `undefined` for an id that is no topic. */
  topic(id: string): Promise<TopicRead | undefined>;
  agenda(id: string): Promise<AgendaRead | undefined>;
  /** The agendas that wait on the owner now, with the tasks each names. */
  openAgendas(): Promise<readonly OpenAgenda[]>;
  /** The topic and every topic joined into it (a topic's tasks stay on the number they were written under): what a list of the topic holds. */
  joinedAll(id: string): Promise<readonly string[]>;
  /** Whether Asks has topics at all. */
  readonly available: boolean;
}

export interface TopicsDeps {
  readonly asks: TopicsAsks;
  readonly rows: { idsOn(topicAskIds: readonly string[], limit: number): Promise<readonly TaskId[]> };
  readonly store: Pick<BoardStore, 'many' | 'read' | 'write'>;
  readonly names: FerretNames;
  readonly changed: (event: BoardChangedEvent) => void | Promise<void>;
  readonly clock: { now(): string };
  readonly machineId: () => string | undefined;
  readonly diagnostics: { warn(message: string): void };
}

const NO_TOPICS = 'this daemon’s Asks has no topics (an older build): topics cannot be read here';

export class TopicsService {
  constructor(private readonly deps: TopicsDeps) {}

  /** The topic's tree, lanes, counts and live to-do list. */
  async tree(topicId: string): Promise<TopicTreeResponse> {
    const topic = await this.requireTopic(topicId);
    const ids = await this.deps.rows.idsOn(await this.deps.asks.joinedAll(topicId), MAX_TOPIC_TASKS);
    const kept = ids.slice(0, MAX_TOPIC_TASKS);
    const { index, tasks } = await this.indexed(await this.deps.store.many(kept));
    return {
      topic: {
        id: topic.id,
        title: topic.topic.title,
        state: topic.state,
        ...(topic.lead === undefined ? {} : { lead: topic.lead }),
      },
      ...drawTopic({ tasks, index }),
      truncated: ids.length > MAX_TOPIC_TASKS,
    };
  }

  /** The owner's open decisions, most freed first; `topic` keeps those that block a task of it, or are asked on it. */
  async decisions(topic?: string): Promise<DecisionsResponse> {
    if (!this.deps.asks.available) throw new BoardError('invalid', NO_TOPICS);
    if (topic !== undefined) await this.requireTopic(topic);
    const { cards } = await this.deps.store.read('open');
    const { index, tasks } = await this.indexed(cards);
    const agendas = await this.deps.asks.openAgendas();
    return {
      decisions: [
        ...rankDecisions({
          tasks,
          index,
          agendas,
          topic: topic === undefined ? undefined : await this.deps.asks.joinedAll(topic),
        }),
      ],
      ...(topic === undefined ? {} : { topic }),
    };
  }

  /**
   * Moves top tasks from `fromId` onto the topic `request.to` (a split). Idempotent: a task already on the target is `already`, so
   * a retry after a crash moves the rest and nothing twice.
   */
  async move(fromId: string, request: TopicMoveRequest, caller: BoardCaller): Promise<TopicMoveResponse> {
    const from = await this.requireTopic(fromId);
    const to = await this.requireTopic(request.to);
    const named = await this.named(request.tasks);
    const onTo = (await this.tree(to.id)).top;
    const agenda = request.agenda === undefined ? undefined : await this.deps.asks.agenda(request.agenda);
    const refusal = splitRefusal({
      caller,
      from: { id: from.id, state: from.state, lead: from.lead, title: from.topic.title },
      to: { id: to.id, state: to.state, lead: to.lead, title: to.topic.title },
      named: named.map(task => ({ id: task.id, parent: task.parent, topicAsk: topicAskOf(task) })),
      onTo,
      agenda,
    });
    if (refusal !== null) throw new BoardError(refusal.code, refusal.message);
    const actor = await actorOf(caller, this.deps.names);
    const moved: TaskId[] = [];
    const already: TaskId[] = [];
    const projects = new Map<BoardProjectId, TaskId[]>();
    for (const task of named) {
      const wrote = await this.deps.store.write(task.id, async current => {
        if (current === undefined)
          throw new BoardError('not-found', `there is no task ${formatTaskRef(task)} on this machine`);
        if (topicAskOf(current) === to.id) return { task: null, result: false };
        // Read again inside the task's own section: another move may have taken it since the checks above.
        const was = current.work?.topic;
        if (current.work === undefined || was === undefined || topicAskOf(current) !== from.id)
          throw new BoardError('invalid', `${formatTaskRef(current)} is not a top task on ${ask(from.id)} any more`);
        const topic = { ferret: to.lead ?? was.ferret, id: to.id };
        const now = this.deps.clock.now();
        // What the owner said on that topic before is no word for this task: from now on it counts (`putOnTopicAt`).
        const put = withEvent(
          { ...current, work: { ...current.work, topic } },
          { type: 'note', text: movedOnNote(topicReference(to.id)) },
          { now, actor: { kind: 'daemon' } },
        );
        const next = withEvent(
          put,
          { type: 'note', text: `moved from ${ask(from.id)} to ${ask(to.id)} (a split)` },
          { now, actor },
        );
        return { task: next, result: true };
      });
      (wrote ? moved : already).push(task.id);
      if (wrote) projects.set(task.projectId, [...(projects.get(task.projectId) ?? []), task.id]);
    }
    for (const [projectId, taskIds] of projects) {
      try {
        await this.deps.changed({ projectId, taskIds });
      } catch (error) {
        this.deps.diagnostics.warn(`the board could not announce a split of ${ask(from.id)}: ${String(error)}`);
      }
    }
    return { from: from.id, to: to.id, moved, already };
  }

  private async requireTopic(id: string): Promise<TopicRead> {
    if (!this.deps.asks.available) throw new BoardError('invalid', NO_TOPICS);
    const topic = await this.deps.asks.topic(id);
    if (topic === undefined) throw new BoardError('not-found', `there is no topic ${ask(id)} on this machine`);
    return topic;
  }

  /** The tasks a split names, as stored: a task that is not here is refused by name, never skipped. */
  private async named(ids: readonly TaskId[]): Promise<readonly Task[]> {
    const found = await this.deps.store.many(ids);
    const byId = new Map(found.map(task => [task.id, task]));
    return ids.map(id => {
      const task = byId.get(id);
      if (task === undefined)
        throw new BoardError('not-found', `there is no task ${formatTaskRef({ id })} on this machine`);
      return task;
    });
  }

  /** The tasks as an index with whatever their dependencies name, . */
  private async indexed(tasks: readonly Task[]) {
    const machine = this.deps.machineId() ?? '';
    const known = new Set(tasks.map(task => task.id));
    const outside = [
      ...new Set(
        tasks
          .flatMap(task => task.dependsOn.map(dependency => dependency.task))
          .filter(ref => !known.has(ref.id) && (ref.machineId === undefined || ref.machineId === machine))
          .map(ref => ref.id),
      ),
    ];
    const extra = outside.length === 0 ? [] : await this.deps.store.many(outside);
    const all = [...tasks, ...extra];
    return { tasks, index: new BoardIndex(all, machine) };
  }
}

/** The ask id of the topic a TOP task names (`work.topic`), by the ask id alone: the ferret in the key is whoever wrote it. */
export const topicAskOf = (task: Task): string | undefined =>
  task.parent !== null || task.work?.topic === undefined ? undefined : task.work.topic.id;

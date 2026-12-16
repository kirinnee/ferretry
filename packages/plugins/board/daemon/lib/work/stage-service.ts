/**
 * THE WORK SERVICE: the two writes that give a task its Work shape and move it (Work wiring E2) — `triage` writes a triage
 * record, `move` moves a task to another stage — over the board's own ports and nothing else.
 *
 * It owns no rule. `stage-rules.ts` decides what a record or a move gives the task (calling part A's `phaseContextOf`,
 * `moveTo`, `routeAfterTriage`); this file reads the stored task, asks authority, makes the child a route calls for, and
 * hands the decision to the board's one task write, so the stamp, the `card.moving` ask and the change feed are the
 * board's own and not a second copy of them.
 *
 * - **Authority is the board's `move`**: the owner, the task's owner ferret, a lead above it, or the ferret holding it. A
 *   helper never triages (that is its lead's call); it moves only a task it holds, like any other move.
 * - **A route's child is made BEFORE the parent is written and under a name of its own** (`work:triage:<parent>:<purpose>`),
 *   so a crash between the two leaves one child and a retry finds it again instead of making a second.
 */
import {
  type BoardProjectId,
  CardCreateRequestSchema,
  type LaneSet,
  type Task,
  type TaskId,
  type TaskRef,
  type TaskResponse,
  type WorkBlock,
  type WorkMoveResponse,
  type WorkStageRequest,
  type WorkTriageRequest,
  formatTaskRef,
  workLaneOfTask,
} from '../../../contract/index.ts';
import type { BoardCaller, BoardStanding } from '../board/authority.ts';
import { BoardError } from '../board/errors.ts';
import { BoardIndex, blockedBy, type LaneSets, taskCategory } from '../board/graph.ts';
import { helperRefusal, NO_HELPERS } from '../board/helper-limits.ts';
import type { BoardWrite, WriteStamp } from '../board/ports.ts';
import type { BoardServiceDependencies } from '../board/service.ts';
import { newTask, requireStanding, withEvent } from '../board/task-actions.ts';
import { daemonStamp, writeStamp } from '../board/working-index.ts';
import { stagedWork, triageChildOf, triagedWork, type TriageChild, type WorkRefusal } from './stage-rules.ts';

/**
 * What the Work service takes from the board service: the one task write (stamped, `card.moving` asked, the move told),
 * the standing a caller has on a task, the task as a view, and what follows a committed write. `BoardService` is one.
 */
export interface WorkHost {
  write<T>(id: TaskId, decide: (current: Task | undefined) => Promise<BoardWrite<T>>, stamp?: WriteStamp): Promise<T>;
  view(id: TaskId): Promise<TaskResponse>;
  standing(caller: BoardCaller, task: Task): Promise<BoardStanding>;
  afterWrite(caller: BoardCaller, task: Task, projects: readonly BoardProjectId[], anchor?: boolean): Promise<void>;
}

/** The board's ports the Work service reads; the same objects the board service was built with. */
export type WorkPorts = Pick<
  BoardServiceDependencies,
  'store' | 'lanes' | 'clock' | 'names' | 'machineId' | 'helpers' | 'serial'
> & {
  /** The refusal-or-task check the board applies to every task it stores (`CardSchema`). */
  readonly valid: (task: Task) => Task;
  /** The actor a caller is recorded as. */
  readonly actorOf: (caller: BoardCaller) => Promise<Task['createdBy']>;
};

/** The stages whose entry needs every dependency done: the work itself and what follows it. */
const NEEDS_UNBLOCKED: readonly string[] = ['work', 'built', 'proven', 'done'];

const refusal = (failed: WorkRefusal): BoardError => new BoardError(failed.code, failed.message);

export class WorkService {
  constructor(
    private readonly ports: WorkPorts,
    private readonly host: WorkHost,
  ) {}

  /**
   * `fy task triage`: writes the record, and makes what its route calls for. The task stays at `triage`: where it goes next
   * is `route` in the answer, and the move is its own call (`move`).
   */
  async triage(
    id: TaskId,
    request: WorkTriageRequest,
    caller: BoardCaller,
    requestId?: string,
  ): Promise<WorkMoveResponse> {
    const task = await this.requireTask(id);
    await this.requireMayMove(caller, task);
    if (caller.kind === 'ferret') {
      const refused = await helperRefusal(this.ports.helpers ?? NO_HELPERS, caller.ferret, 'triage tasks');
      if (refused !== null) throw new BoardError('forbidden', refused);
    }
    const record = request.triage;
    let replayed = false;
    const stamp =
      requestId === undefined
        ? undefined
        : writeStamp(caller, requestId, { id, triage: record }, () => (replayed = true));
    // A request this caller already made is answered from the first write, before anything is judged again.
    if (stamp !== undefined && (await this.ports.store.answered(stamp)) !== undefined) return await this.repeated(id);
    const plan = await this.judgedTriage(task, request);
    const child = triageChildOf(task, plan.route);
    // The children are made under their own stamp, and only once the record is known to be acceptable.
    const made = child === null ? [] : [await this.makeChild(task, child, caller)];
    const next = await this.host.write(
      id,
      async current => {
        const held = this.requireCard(current, id);
        const decided = triagedWork(held, record, await this.triageFacts(held));
        if (!decided.ok) throw refusal(decided.error);
        const now = this.ports.clock.now();
        const actor = await this.ports.actorOf(caller);
        const lane = workLaneOfTask({ work: decided.value.work, assignee: held.assignee }) ?? 'new';
        let written: Task = withEvent(
          { ...held, work: decided.value.work, laneId: lane },
          {
            type: 'triaged',
            kind: record.kind,
            size: record.size,
            risk: record.risk.level,
            route: decided.value.route,
            made: made.map(ref => ref.id),
            lane,
          },
          { now, actor },
        );
        // The parent waits for what its route made: a mitigation or a scoping find-out is finished work or the parent is not.
        for (const ref of made) {
          if (written.dependsOn.some(dependency => dependency.task.id === ref.id)) continue;
          written = withEvent(
            { ...written, dependsOn: [...written.dependsOn, { task: { id: ref.id }, until: 'shipped' }] },
            { type: 'depended', task: { id: ref.id }, until: 'shipped' },
            { now, actor },
          );
        }
        const stored = this.ports.valid(written);
        return { task: stored, result: stored };
      },
      stamp,
    );
    if (!replayed) await this.host.afterWrite(caller, next, [next.projectId]);
    return { ...(await this.host.view(id)), route: plan.route, made };
  }

  /** `fy task stage`: moves the task to `request.stage` by part A's table, or records what discovery found. */
  async move(
    id: TaskId,
    request: WorkStageRequest,
    caller: BoardCaller,
    requestId?: string,
  ): Promise<WorkMoveResponse> {
    const task = await this.requireTask(id);
    await this.requireMayMove(caller, task);
    await this.requireChildrenExist(task, request);
    await this.requireUnblocked(task, request.stage);
    let replayed = false;
    const stamp =
      requestId === undefined
        ? undefined
        : writeStamp(caller, requestId, { id, stage: request }, () => (replayed = true));
    if (stamp !== undefined && (await this.ports.store.answered(stamp)) !== undefined) return await this.repeated(id);
    const next = await this.host.write(
      id,
      async current => {
        const held = this.requireCard(current, id);
        const now = this.ports.clock.now();
        const decided = stagedWork(held, request, now);
        if (!decided.ok) throw refusal(decided.error);
        const { work, from, to, reason } = decided.value;
        const lane = workLaneOfTask({ work, assignee: held.assignee }) ?? 'new';
        const stored = this.ports.valid(
          withEvent(
            { ...held, work, laneId: lane },
            { type: 'staged', from, to, reason, lane },
            { now, actor: await this.ports.actorOf(caller) },
          ),
        );
        return { task: stored, result: stored };
      },
      stamp,
    );
    if (!replayed) await this.host.afterWrite(caller, next, [next.projectId]);
    return { ...(await this.host.view(id)), made: [] };
  }

  /** The answer to a request made before: the task as it stands, with the route and the tasks its first triage recorded. */
  private async repeated(id: TaskId): Promise<WorkMoveResponse> {
    const answer = await this.host.view(id);
    const event = answer.card.history.findLast(each => each.type === 'triaged');
    return {
      ...answer,
      ...(event?.type === 'triaged' ? { route: event.route } : {}),
      made: event?.type === 'triaged' ? event.made.map(made => ({ id: made })) : [],
    };
  }

  // -------------------------------------------------------------------------------------------------------------------
  // What a write is judged on
  // -------------------------------------------------------------------------------------------------------------------

  private async requireTask(id: TaskId): Promise<Task> {
    this.requireMachine();
    return this.requireCard(await this.ports.store.get(id), id);
  }

  private requireCard(current: Task | undefined, id: TaskId): Task {
    if (current === undefined) throw new BoardError('not-found', `there is no task &${id} on this machine`);
    return current;
  }

  private requireMachine(): string {
    const machineId = this.ports.machineId();
    if (machineId === undefined) throw new BoardError('invalid', 'the daemon identity is not open yet');
    return machineId;
  }

  /** The caller may move this task: the board's own `move` standings, so a triage and a stage move never widen them. */
  private async requireMayMove(caller: BoardCaller, task: Task): Promise<void> {
    const standing = await this.host.standing(caller, task);
    requireStanding('move', standing, task);
  }

  /** Whether the record is acceptable for the task as it stands, before anything is made for its route. */
  private async judgedTriage(task: Task, request: WorkTriageRequest) {
    const decided = triagedWork(task, request.triage, await this.triageFacts(task));
    if (!decided.ok) throw refusal(decided.error);
    return decided.value;
  }

  private async triageFacts(task: Task) {
    const laneSet = task.work === undefined ? await this.ports.lanes.laneSet(task.projectId) : null;
    const category =
      laneSet === null ? undefined : taskCategory(task, new Map<BoardProjectId, LaneSet>([[task.projectId, laneSet]]));
    return {
      closedLane: category === 'closed',
      hasChildren: (await this.ports.store.childrenOf([task.id])).some(child => child.dropped === null),
    };
  }

  /** A fanned-out discovery names the tasks it made: each is a task on this machine, and none is the task itself. */
  private async requireChildrenExist(task: Task, request: WorkStageRequest): Promise<void> {
    const outcome = request.discovery?.outcome;
    if (outcome?.outcome !== 'fanned-out') return;
    if (outcome.children.includes(task.id))
      throw new BoardError('invalid', `${formatTaskRef(task)} cannot fan out into itself`);
    const found = new Set((await this.ports.store.many(outcome.children)).map(child => child.id));
    const missing = outcome.children.filter(child => !found.has(child));
    if (missing.length > 0)
      throw new BoardError(
        'invalid',
        `there is no task ${missing.map(child => `&${child}`).join(', ')} to fan out into`,
      );
  }

  /** The work and what follows it start only when what the task waits on is done (the same rule a lane move kept). */
  private async requireUnblocked(task: Task, to: string): Promise<void> {
    if (!NEEDS_UNBLOCKED.includes(to) || task.dependsOn.length === 0) return;
    const around = await this.ports.store.neighbourhood(task.id);
    const index = new BoardIndex(around, this.requireMachine());
    const found = await Promise.all(
      [...new Set(around.map(card => card.projectId))].map(
        async project => [project, await this.ports.lanes.laneSet(project)] as const,
      ),
    );
    const laneSets: LaneSets = new Map(
      found.flatMap(([project, laneSet]) => (laneSet === null ? [] : [[project, laneSet] as const])),
    );
    const waiting = blockedBy(index.get(task) ?? task, index, laneSets);
    if (waiting.length > 0)
      throw new BoardError(
        'blocked-by',
        `${formatTaskRef(task)} cannot start ${to} while it waits on ${waiting.map(formatTaskRef).join(', ')}`,
      );
  }

  // -------------------------------------------------------------------------------------------------------------------
  // The child a route calls for
  // -------------------------------------------------------------------------------------------------------------------

  /**
   * The task a triage route makes under `parent`: owned by the same lead, private like any sub-task, born in the Work shape
   * the route names. One per (parent, purpose): a retry answers the first one's id and makes no second.
   */
  private async makeChild(parent: Task, child: TriageChild, caller: BoardCaller): Promise<TaskRef> {
    const machineId = this.requireMachine();
    const laneSet = await this.ports.lanes.laneSet(parent.projectId);
    if (laneSet === null)
      throw new BoardError(
        'no-lane-set',
        'this project has no lanes yet; propose them first with `fy board lanes propose`',
      );
    const request = CardCreateRequestSchema.parse({
      kind: 'feature',
      title: child.title,
      ask: parent.ask,
      brief: child.brief,
      parent: { id: parent.id },
      projectId: parent.projectId,
      workflow: parent.workflow,
    });
    const index = new BoardIndex([parent], machineId);
    const now = this.ports.clock.now();
    const actor = await this.ports.actorOf(caller);
    const work: WorkBlock = {
      kind: child.kind,
      stage: 'triage',
      ...(child.emergency ? { emergency: true, priority: 'urgent' as const } : {}),
    };
    const key = `work:triage:${parent.id}:${child.purpose}`;
    const made = await this.ports.store.create(
      'feature',
      async id => {
        const base = newTask(request, {
          id,
          machineId,
          now,
          actor,
          standing: 'owner',
          owner: parent.owner,
          projectId: parent.projectId,
          laneSet,
          index,
        });
        const stored = this.ports.valid({
          ...base,
          askedBy: parent.askedBy ?? 'agent',
          visibility: 'private',
          visibilitySource: 'default',
          work,
          laneId: workLaneOfTask({ work, assignee: null }) ?? 'new',
        });
        return { task: stored, result: stored };
      },
      daemonStamp(key, { parent: parent.id, purpose: child.purpose }, () => undefined),
    );
    if (made.result !== undefined) await this.host.afterWrite({ kind: 'daemon' }, made.result, [parent.projectId]);
    return { id: made.id };
  }
}

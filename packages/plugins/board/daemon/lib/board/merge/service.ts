/**
 * JOINING TASKS (docs/board.md § Joining tasks): `join` makes one task out of several, `undo` takes one of them out again. Everything a join changes
 * is one write (`TogetherStore`): a stop in the middle, a second join or a press of the owner's in the same moment finds all of it or nothing.
 *
 * What follows the write (the question about the old plan is taken back, the ferret on the old task is told) stands in other stores. It is done once
 * right after it and looked after once more at a start ({@link TaskMerges.look}); each of those is keyed, so twice is once.
 */
import {
  type BoardProjectId,
  formatTaskRef,
  type JoinedFrom,
  type JoinedInto,
  MAX_MERGE_WHY,
  MERGE_UNDO_DAYS,
  type Task,
  type TaskActionRequest,
  type TaskActor,
  type TaskId,
  type TaskMergeRequest,
  type TaskMergeResponse,
  TaskMergeResponseSchema,
  type TaskMergeUndoRequest,
  type TaskResponse,
  type TaskView,
} from '../../../../contract/index.ts';
import { type ArchivedBoards, refuseArchived } from '../archived.ts';
import { type BoardCaller, effectiveAssignee } from '../authority.ts';
import { BoardError, BoardUnavailableError } from '../errors.ts';
import { BoardIndex } from '../graph.ts';
import { shown } from '../held-ready.ts';
import type { BoardClock, BoardStore, FerretFocus, FerretNames, WriteStamp } from '../ports.ts';
import { actorOf, requireValidTask } from '../service.ts';
import { workingIndex, writeStamp } from '../working-index.ts';
import { type MergeAuthorityPorts, requireLead, requireMayJoin, requireOneProject, requireRead } from './authority.ts';
import { planMerge } from './plan-merge.ts';
import { planUndo } from './plan-undo.ts';
import type { MergeRecords, TogetherStore, TogetherWrite } from './ports.ts';
import { actorName, endOf, type MergeRecord } from './record.ts';

interface Move {
  readonly card: TaskId;
  readonly from: string;
  readonly to: string;
}

export interface TaskMergePorts extends MergeAuthorityPorts {
  readonly store: Pick<BoardStore, 'read' | 'many' | 'neighbourhood' | 'childrenOf' | 'get' | 'replayed'> &
    TogetherStore;
  readonly records: MergeRecords;
  /** The dependency section with the settle of the clash queue after the write. */
  readonly together: <T>(write: () => Promise<T>) => Promise<T>;
  readonly afterWrite: (caller: BoardCaller, task: Task, projects: readonly BoardProjectId[]) => Promise<void>;
  readonly clock: BoardClock;
  readonly names: FerretNames;
  readonly machineId: () => string | undefined;
  readonly archived?: ArchivedBoards;
  readonly moving?: (
    move: Move & { readonly by: TaskActor },
  ) => Promise<{ readonly allow: true } | { readonly allow: false; readonly reason: string }>;
  readonly moved?: (move: Move) => void;
  /** Whether the plans of `old` come to the owner by a word that does not stand for `into` anyway. */
  readonly asks: (old: Task, into: Task) => Promise<boolean>;
  readonly focus: Pick<FerretFocus, 'focusOfAll' | 'anchorOf'>;
  /** One line to a ferret that runs, in its own name; the same key twice is one line. One that does not run hears nothing. */
  readonly tell: (ferret: string, text: string, key: string) => Promise<void>;
  /** The one ferret the hearing rule names for what belongs to this ferret (`whoHears`); `undefined`: nobody. Left out: only the holder hears. */
  readonly hears?: (ferret: string) => Promise<string | undefined>;
  /** What waited for the owner's yes is asked again, once; the sentence for the ferret when something is. */
  readonly askAgain: (task: Task) => Promise<string | undefined>;
  /** Asks are read again: what stood on the old number stands on the other task now. */
  readonly changed: () => void;
  readonly warn: (message: string) => void;
}

/** How often a write is decided anew when another one came between: the tasks it touches are held from the second look on. */
const TRIES = 5;
/** How far back a start looks for a join whose lines may be missing. */
const LOOK_BACK_MS = 24 * 60 * 60 * 1000;
/** How far back a ferret that is started again is told where its task went: as long as a join can be taken back. */
const AGAIN_MS = MERGE_UNDO_DAYS * LOOK_BACK_MS;

const ref = (id: TaskId): string => formatTaskRef({ id });

const elsewhere = (id: TaskId, end: TaskId): BoardError =>
  new BoardError(
    'invalid',
    `${ref(id)} was joined into ${ref(end)}: do this on ${ref(end)}, or take the join back first (fy task merge --undo ${id})`,
  );

interface Landed {
  readonly tasks: readonly Task[];
  readonly answer: TaskMergeResponse;
  readonly records: readonly MergeRecord[];
}

type Decided = Pick<TogetherWrite<Landed>, 'made' | 'undone'> & {
  readonly tasks: readonly Task[];
  readonly answer: TaskMergeResponse;
};

export class TaskMerges {
  constructor(private readonly ports: TaskMergePorts) {}

  async join(
    into: TaskId,
    request: TaskMergeRequest,
    caller: BoardCaller,
    requestId?: string,
  ): Promise<TaskMergeResponse> {
    await requireLead(this.ports, caller);
    const from = [...new Set(request.from)];
    const landed = await this.write(
      caller,
      requestId,
      { join: into, request },
      async () => {
        const index = await workingIndex(this.ports.store, this.machine(), into, from, true);
        const cards = new Map(index.cards.map(task => [task.id, task]));
        for (const id of from)
          for (const task of await this.ports.store.neighbourhood(id))
            if (!cards.has(task.id)) cards.set(task.id, task);
        // One that went into another task before may be a part of these too: it stands under them again when its own join is taken back.
        const gone = (await this.ports.records.ways()).map(way => way.old).filter(id => !cards.has(id));
        for (const task of await this.ports.store.many(gone))
          if (task.parent !== null && from.includes(task.parent.id)) cards.set(task.id, task);
        const around = new BoardIndex([...cards.values()], index.machineId);
        const beside = from.flatMap(id => [...around.children(id), ...around.dependents(id)]).map(task => task.id);
        return { cards: [...cards.values()], held: [into, ...from, ...beside] };
      },
      async (cards, now, actor) => {
        const named = [into, ...from].map(id => this.required(cards, id));
        const [target, ...olds] = named as [Task, ...Task[]];
        await this.requireStanding(named);
        for (const task of named) await requireMayJoin(this.ports, caller, task);
        for (const old of olds) requireRead(caller, old);
        requireOneProject(caller, named);
        const asks = new Set<TaskId>();
        for (const old of olds) if (await this.ports.asks(old, target)) asks.add(old.id);
        const stand = await this.standOn(from);
        const plan = planMerge({
          cards: [...cards.values()],
          machineId: this.machine(),
          ...{ from, into, why: request.why, now, actor, asks },
          joined: new Set((await this.ports.records.ways()).map(way => way.old)),
          hidden: (await this.ports.records.into(into)).find(record => record.hidden !== undefined)?.hidden,
          on: id => ({
            on: stand.flatMap(each => (each.id === id ? [each.ferret] : [])),
            anchored: stand.flatMap(each => (each.id === id && each.anchored ? [each.ferret] : [])),
          }),
        });
        return {
          tasks: plan.tasks,
          made: plan.records,
          answer: { into, tasks: from, left: [...plan.left] },
        };
      },
    );
    for (const record of landed.records) await this.joined(record);
    return landed.answer;
  }

  async undo(
    old: TaskId,
    request: TaskMergeUndoRequest,
    caller: BoardCaller,
    requestId?: string,
  ): Promise<TaskMergeResponse> {
    await requireLead(this.ports, caller);
    const landed = await this.write(
      caller,
      requestId,
      { undo: old, request },
      async () => {
        const record = await this.standing(old);
        const named = [...record.parts, ...record.waits].map(each => each.id);
        const index = await workingIndex(this.ports.store, this.machine(), old, [record.into, ...named], true);
        return { cards: index.cards, held: [old, record.into, ...named] };
      },
      async (cards, now, actor) => {
        const record = await this.standing(old);
        const target = this.required(cards, record.into);
        // The record knows who joined them. The task's own story may not: one that was dropped before got only a note.
        if (record.by.kind === 'owner' && caller.kind === 'ferret')
          throw new BoardError(
            'forbidden',
            `the owner joined ${ref(old)} into ${ref(record.into)}, so only the owner takes that back`,
          );
        const further = await this.ports.records.of(record.into);
        if (further?.stands === true)
          throw new BoardError(
            'invalid',
            `${ref(record.into)} was joined into ${ref(further.record.into)} since: undo ${ref(record.into)} into ${ref(further.record.into)} first (fy task merge --undo ${record.into})`,
          );
        const task = this.required(cards, old);
        for (const each of [task, target]) await requireMayJoin(this.ports, caller, each);
        if (Date.parse(record.until) <= Date.parse(now))
          throw new BoardError(
            'invalid',
            `${ref(old)} was joined into ${ref(record.into)} more than 30 days ago, so that is not taken back any more. The owner can still bring it back by itself: fy task bring-back ${old}`,
          );
        const plan = planUndo({
          cards: [...cards.values()],
          machineId: this.machine(),
          ...{ record, why: request.why, now, actor },
          others: (await this.ports.records.into(record.into)).some(
            each => each.old !== old && each.hidden !== undefined,
          ),
        });
        return {
          tasks: plan.tasks,
          undone: { record: { ...record, undoneAt: now }, at: now },
          answer: { into: record.into, tasks: [old], left: [...plan.left] },
        };
      },
    );
    for (const record of landed.records) await this.apart(record);
    return landed.answer;
  }

  /** Where the task is now: the end of the way, or `undefined` when it stands by itself. */
  async endOf(id: TaskId): Promise<TaskId | undefined> {
    const own = await this.ports.records.of(id);
    if (own?.stands !== true) return undefined;
    let end = own.record.into;
    for (const seen = new Set<TaskId>([id, end]); ; ) {
      const next = await this.ports.records.of(end);
      if (next?.stands !== true || seen.has(next.record.into)) return end;
      end = next.record.into;
      seen.add(end);
    }
  }

  /** The ends of every way that stands, read once: for a reader of many tasks. */
  async ends(): Promise<ReadonlyMap<TaskId, TaskId>> {
    const next = new Map((await this.ports.records.ways()).map(way => [way.old, way.into]));
    return new Map([...next.keys()].map(id => [id, endOf(id, next) as TaskId]));
  }

  /** For the GitHub watch: the branches that came along beside the one a task has itself, by the task they are for now. */
  async branches(): Promise<ReadonlyMap<TaskId, readonly { readonly from: TaskId; readonly branch: string }[]>> {
    const found = new Map<TaskId, { from: TaskId; branch: string }[]>();
    const branches = await this.ports.records.branches();
    const ends = branches.length === 0 ? new Map<TaskId, TaskId>() : await this.ends();
    for (const { old, into, branch } of branches) {
      const end = ends.get(into) ?? into;
      found.set(end, [...(found.get(end) ?? []), { from: old, branch }]);
    }
    return found;
  }

  /** The task as its own page shows it: where it went, and what came to it. A read that fails leaves both out and says so in the log. */
  async told(answer: TaskResponse): Promise<TaskResponse> {
    try {
      const { card } = answer;
      const joinedInto = await this.wentInto(card);
      const joinedFrom = await this.cameFrom(card.id);
      if (joinedInto === undefined && joinedFrom.length === 0) return answer;
      return {
        ...answer,
        card: {
          ...card,
          ...(joinedInto === undefined ? {} : { joinedInto }),
          ...(joinedFrom.length === 0 ? {} : { joinedFrom: [...joinedFrom] }),
        },
      };
    } catch (error) {
      this.ports.warn(`what was joined with ${ref(answer.card.id)} could not be read: ${String(error)}`);
      return answer;
    }
  }

  /**
   * An act of a person or a ferret on a number that was joined: what adds to a task goes to the end of the way, a person's "bring back" takes the
   * join back, and anything else names the task to do it on. `undefined`: it is an act like any other, and judged as ever.
   */
  async acts(
    id: TaskId,
    request: TaskActionRequest,
    caller: BoardCaller,
    requestId: string | undefined,
    board: {
      readonly act: (id: TaskId) => Promise<TaskResponse>;
      readonly card: (id: TaskId) => Promise<TaskResponse>;
    },
  ): Promise<TaskResponse | undefined> {
    if (caller.kind === 'daemon') return undefined;
    // The undo inside a "bring back" is a request of its own, so that a press sent twice is answered as the first and undoes nothing twice.
    const undoing = requestId === undefined ? undefined : `${requestId}.undo`;
    const end = await this.endOf(id);
    if (end === undefined) return undefined;
    switch (request.action) {
      case 'note':
      case 'link':
      case 'clarify':
      case 'focus':
        return await board.act(end);
      case 'bring-back': {
        const own = await this.ports.records.of(id);
        if (own === undefined || Date.parse(own.record.until) <= Date.parse(this.ports.clock.now())) return undefined;
        return await this.broughtBack(id, request.reason, caller, undoing, board);
      }
      default:
        throw elsewhere(id, end);
    }
  }

  /** Refuses what changes a task by itself (its stage, its plan, its design) under a number that leads on: there it would end the join by halves. */
  async requireItself(id: TaskId): Promise<void> {
    const end = await this.endOf(id);
    if (end !== undefined) throw elsewhere(id, end);
  }

  /** Refuses to hang another task on a number that leads on: what waits on it, or stands under it, would wait on nothing. */
  async requireNamed(ids: readonly (TaskId | undefined)[]): Promise<void> {
    for (const id of ids) {
      const end = id === undefined ? undefined : await this.endOf(id);
      if (id !== undefined && end !== undefined)
        throw new BoardError('invalid', `${ref(id)} was joined into ${ref(end)}: name ${ref(end)} instead`);
    }
  }

  /** A "bring back" takes the join back; one that had been dropped before the join is then brought back from that drop too, in the one press. */
  private async broughtBack(
    id: TaskId,
    reason: string | undefined,
    caller: BoardCaller,
    requestId: string | undefined,
    board: {
      readonly act: (id: TaskId) => Promise<TaskResponse>;
      readonly card: (id: TaskId) => Promise<TaskResponse>;
    },
  ): Promise<TaskResponse> {
    await this.undo(id, reason === undefined ? {} : { why: reason.slice(0, MAX_MERGE_WHY) }, caller, requestId);
    const stands = (await this.ports.store.get(id))?.dropped === null;
    return stands ? await board.card(id) : await board.act(id);
  }

  /** Whether the task stands joined into another: a join that stands, taken back or not yet past its day. */
  async standsJoined(id: TaskId): Promise<boolean> {
    return (await this.ports.records.of(id))?.stands === true;
  }

  /** Whether the ferret came to this task with one that was joined into it, and does not hold it itself: it adds to it, and ends it by nothing. */
  async cameAlong(id: TaskId, ferret: string): Promise<boolean> {
    const seen = new Set<TaskId>();
    for (let level: readonly TaskId[] = [id]; level.length > 0; ) {
      const next: TaskId[] = [];
      for (const each of level) {
        if (seen.has(each)) continue;
        seen.add(each);
        next.push(...(await this.ports.records.into(each)).map(record => record.old));
      }
      if ((await this.ports.store.many(next)).some(task => effectiveAssignee(task) === ferret)) return true;
      level = next;
    }
    return false;
  }

  /** What a join kept is judged by the rules of now: an older one kept it for every plan that came to the owner by default. */
  private async stillAsks(old: TaskId, into: TaskId): Promise<boolean> {
    const [one, other] = [await this.ports.store.get(old), await this.ports.store.get(into)];
    return one === undefined || other === undefined || (await this.ports.asks(one, other));
  }

  /** Whether the yes to this task is the owner's because of a task that was joined into it, or into one above it. */
  async asksAlong(task: Task): Promise<boolean> {
    const seen = new Set<TaskId>();
    for (let at: Task | undefined = task; at !== undefined && !seen.has(at.id); ) {
      seen.add(at.id);
      const waits: TaskId[] = [at.id];
      for (let each = waits.shift(); each !== undefined; each = waits.shift())
        for (const record of await this.ports.records.into(each)) {
          if (record.asks && (await this.stillAsks(record.old, record.into))) return true;
          if (!seen.has(record.old)) waits.push(record.old);
          seen.add(record.old);
        }
      at = at.parent === null ? undefined : await this.ports.store.get(at.parent.id);
    }
    return false;
  }

  /** Once after a start: a stop right after a join, or after its undo, may have kept a line or a question back. */
  async look(): Promise<void> {
    for (const { record, stands } of await this.recent(LOOK_BACK_MS)) {
      if (stands) await this.joined(record);
      else if (record.undoneAt !== undefined) await this.apart(record);
    }
  }

  /** A ferret that had stopped runs again: a task of its own may have gone into another one meanwhile, and it hears so now. */
  async runsAgain(ferret: string): Promise<void> {
    for (const { record, stands } of await this.recent(AGAIN_MS))
      if (stands)
        await this.quietly(record.old, async () => {
          const [old, target] = await this.both(record);
          if (old !== undefined && target !== undefined && (await this.workers(record, old)).includes(ferret))
            await this.sayJoined(record, target, ferret);
        });
  }

  // ── inside ──────────────────────────────────────────────────────────────────────────────────────────────────

  private async recent(ms: number) {
    return await this.ports.records.recent(new Date(Date.parse(this.ports.clock.now()) - ms).toISOString());
  }

  private machine(): string {
    const machineId = this.ports.machineId();
    if (machineId === undefined) throw new BoardUnavailableError('the daemon identity is not open yet');
    return machineId;
  }

  private required(cards: ReadonlyMap<TaskId, Task>, id: TaskId): Task {
    const task = cards.get(id);
    if (task === undefined) throw new BoardError('not-found', `there is no task ${ref(id)} on this machine`);
    return task;
  }

  /** Which ferrets stand on these tasks now, and whether what they hand on goes under them too. */
  private async standOn(tasks: readonly TaskId[]) {
    const on = [...(await this.ports.focus.focusOfAll())].flatMap(([ferret, task]) => {
      const id = tasks.find(each => each === task?.id);
      return id === undefined ? [] : [{ ferret, id }];
    });
    return await Promise.all(
      on
        .sort((left, right) => left.ferret.localeCompare(right.ferret))
        .map(async each => ({
          ...each,
          anchored: (await this.ports.focus.anchorOf(each.ferret))?.id === each.id,
        })),
    );
  }

  /** The join that took the task, while it stands. */
  private async standing(old: TaskId): Promise<MergeRecord> {
    const found = await this.ports.records.of(old);
    if (found?.stands !== true)
      throw new BoardError('invalid', `${ref(old)} is not joined into another task: there is nothing to take back`);
    return found.record;
  }

  /** None of the tasks went into another one already. */
  private async requireStanding(tasks: readonly Task[]): Promise<void> {
    for (const task of tasks) {
      const end = await this.endOf(task.id);
      if (end !== undefined)
        throw new BoardError(
          'invalid',
          `${ref(task.id)} was joined into ${ref(end)} already: name ${ref(end)} instead`,
        );
    }
  }

  /** The one write: read, held, decided on what is held, stored whole; read again when somebody was faster. */
  private async write(
    caller: BoardCaller,
    requestId: string | undefined,
    asked: unknown,
    read: () => Promise<{ readonly cards: readonly Task[]; readonly held: readonly TaskId[] }>,
    decide: (cards: ReadonlyMap<TaskId, Task>, now: string, actor: TaskActor) => Promise<Decided>,
  ): Promise<Landed> {
    let replayed = false;
    const stamp = requestId === undefined ? undefined : writeStamp(caller, requestId, asked, () => (replayed = true));
    // A repeat is answered before anything is judged again: by then the join it asked for stands, or the one it undid is gone.
    if (stamp !== undefined && (await this.ports.store.replayed(stamp)) !== undefined)
      return { tasks: [], answer: await this.answeredBefore(stamp), records: [] };
    let moves: readonly Move[] = [];
    const attempt = async (): Promise<Landed> => {
      const { held } = await read();
      return await this.ports.store.writeTogether<Landed>(
        held,
        async stored => {
          // Read again now that they are held: a part or a wait that came to one of them a moment ago goes along too.
          const { cards, held: named } = await read();
          if (named.some(id => !held.includes(id)))
            throw new BoardError('version-conflict', 'another task came to it in the same moment');
          const now = this.ports.clock.now();
          const actor = await actorOf(caller, this.ports.names);
          const all = new Map(cards.map(task => [task.id, stored.get(task.id) ?? task]));
          for (const task of stored.values()) all.set(task.id, task);
          const decided = await decide(all, now, actor);
          const tasks = decided.tasks.map(task => requireValidTask(shown(stored.get(task.id), task)));
          for (const project of new Set(
            [decided.answer.into, ...decided.answer.tasks].flatMap(id => all.get(id)?.projectId ?? []),
          ))
            await refuseArchived(this.ports.archived, project);
          moves = await this.asked(tasks, stored, actor);
          const records = [...(decided.made ?? []), ...(decided.undone === undefined ? [] : [decided.undone.record])];
          return {
            tasks,
            ...(decided.made === undefined ? {} : { made: decided.made }),
            ...(decided.undone === undefined ? {} : { undone: decided.undone }),
            answer: decided.answer,
            result: { tasks, answer: decided.answer, records },
          };
        },
        stamp,
      );
    };
    const landed = await this.ports.together(async () => await this.tried(attempt));
    if (replayed) return { tasks: [], answer: await this.answeredBefore(stamp), records: [] };
    for (const move of moves) this.ports.moved?.(move);
    for (const task of landed.tasks) await this.ports.afterWrite({ kind: 'daemon' }, task, [task.projectId]);
    this.ports.changed();
    return landed;
  }

  private async tried<T>(attempt: () => Promise<T>): Promise<T> {
    for (let left = TRIES; ; left -= 1)
      try {
        return await attempt();
      } catch (error) {
        if (left <= 1 || !(error instanceof BoardError) || error.code !== 'version-conflict') throw error;
      }
  }

  private async answeredBefore(stamp: WriteStamp | undefined): Promise<TaskMergeResponse> {
    const before = stamp === undefined ? undefined : await this.ports.store.replayed(stamp);
    const parsed = TaskMergeResponseSchema.safeParse(before?.answer);
    if (!parsed.success) throw new BoardUnavailableError('the answer of the first request could not be read');
    return parsed.data;
  }

  /** `card.moving` is asked of every task that changes lanes, as for any other write. */
  private async asked(
    tasks: readonly Task[],
    stored: ReadonlyMap<TaskId, Task>,
    by: TaskActor,
  ): Promise<readonly Move[]> {
    const moves = tasks.flatMap(task => {
      const from = stored.get(task.id)?.laneId;
      return from === undefined || from === task.laneId ? [] : [{ card: task.id, from, to: task.laneId }];
    });
    for (const move of moves) {
      const verdict = (await this.ports.moving?.({ ...move, by })) ?? { allow: true as const };
      if (!verdict.allow) throw new BoardError('forbidden', verdict.reason);
    }
    return moves;
  }

  /** After a join: who worked on the old task hears where it went. It stands on the other one by the write itself. */
  private async joined(record: MergeRecord): Promise<void> {
    await this.quietly(record.old, async () => {
      const [old, target] = await this.both(record);
      if (old === undefined || target === undefined) return;
      for (const ferret of await this.workers(record, old)) await this.sayJoined(record, target, ferret);
    });
  }

  /** The one line of a join: the same key each time, so a ferret reads it once. Whoever joined them knows it. */
  private async sayJoined(record: MergeRecord, target: Task, ferret: string): Promise<void> {
    if (record.by.kind === 'ferret' && record.by.ferret === ferret) return;
    const has = effectiveAssignee(target);
    const whose = has === ferret ? '' : ` ${await this.ports.names.nameOf(has)} has it.`;
    await this.ports.tell(
      ferret,
      `${ref(record.old)} was joined into ${ref(target.id)}: go on there.${whose} Read it first: fy task show ${target.id}`,
      `joined.${record.old}.${record.at}`,
    );
  }

  /** After the join was taken back: what still needs the owner's yes is asked again, and the ferret of the old task hears that it is its own again. */
  private async apart(record: MergeRecord): Promise<void> {
    await this.quietly(record.old, async () => {
      const [old, target] = await this.both(record);
      if (old === undefined || target === undefined || old.dropped !== null || record.was === null) return;
      const asked = await this.ports.askAgain(old);
      for (const ferret of await this.workers(record, old))
        await this.ports.tell(
          ferret,
          `${ref(old.id)} stands by itself again, the join into ${ref(target.id)} was taken back. ${ferret === effectiveAssignee(old) && asked !== undefined ? asked : `Go on with it where it was: fy task show ${old.id}`}`,
          `apart.${old.id}.${record.undoneAt ?? record.at}`,
        );
    });
  }

  /**
   * Who hears of a join: whoever holds the old task (unless it was dropped before) and the one ferret the hearing rule names for the holder, when that is another one.
   * Not everybody who had the old task in focus: that was a line for every ferret that once looked at it.
   */
  private async workers(record: MergeRecord, old: Task): Promise<readonly string[]> {
    if (record.was === null) return [];
    const holder = effectiveAssignee(old);
    const hearer = await this.ports.hears?.(holder);
    return [...new Set([holder, ...(hearer === undefined ? [] : [hearer])])];
  }

  private async both(record: MergeRecord): Promise<readonly [Task | undefined, Task | undefined]> {
    return [await this.ports.store.get(record.old), await this.ports.store.get(record.into)];
  }

  /** What stands is written already: a line that cannot be said now is said at the next start. */
  private async quietly(id: TaskId, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      this.ports.warn(`what follows a join of ${ref(id)} is not all done: ${String(error)}`);
    }
  }

  private async wentInto(card: TaskView): Promise<JoinedInto | undefined> {
    if (card.dropped === null) return undefined;
    const own = await this.ports.records.of(card.id);
    const end = own?.stands === true ? await this.endOf(card.id) : undefined;
    if (own === undefined || end === undefined) return undefined;
    const { record } = own;
    const target = await this.ports.store.get(end);
    return {
      id: end,
      title: target?.title ?? '',
      ...(end === record.into ? {} : { first: record.into }),
      by: actorName(record.by),
      ...{ at: record.at, why: record.why, until: record.until },
    };
  }

  private async cameFrom(id: TaskId): Promise<readonly JoinedFrom[]> {
    const records = await this.ports.records.into(id);
    if (records.length === 0) return [];
    const olds = new Map((await this.ports.store.many(records.map(each => each.old))).map(task => [task.id, task]));
    return records.flatMap(record => {
      const old = olds.get(record.old);
      return old === undefined
        ? []
        : [
            {
              ...{ id: old.id, title: old.title, brief: old.brief },
              ask: { text: old.ask.text, source: old.ask.source },
              by: actorName(record.by),
              ...{ at: record.at, why: record.why, until: record.until },
              ...(record.branch === undefined || record.branch.carried ? {} : { branch: record.branch.name }),
              ended: record.ended,
            },
          ];
    });
  }
}

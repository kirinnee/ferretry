/** Joining tasks over the store in memory: the records of the joins, the one write of several tasks, and every port as a fake that says what it was asked. */
import { applyEvents, factsOf, type Task, type TaskId, type TaskMergeUndoRequest } from '../../contract/index.ts';
import { type BoardCaller, BoardError, standingOf, ancestorsOf } from '../../daemon/lib/board/index.ts';
import type { MergeRecords, TogetherStore, TogetherWrite } from '../../daemon/lib/board/merge/ports.ts';
import { counts, type MergeRecord, MergeRecordSchema } from '../../daemon/lib/board/merge/record.ts';
import { type TaskMergePorts, TaskMerges } from '../../daemon/lib/board/merge/service.ts';
import type { WriteStamp } from '../../daemon/lib/board/ports.ts';
import {
  boardTask,
  DIRECTORY,
  FakeFocus,
  FakeParents,
  MACHINE,
  MemoryBoardStore,
  NAMES,
  NOW,
  PROJECT,
} from './board.ts';

export const LEAD: BoardCaller = { kind: 'ferret', ferret: 'lead' };
export const OWNER: BoardCaller = { kind: 'owner' };

class MemoryRecords implements MergeRecords {
  readonly rows = new Map<TaskId, { record: MergeRecord; state: 'stands' | 'undone' }>();
  constructor(private readonly store: MemoryBoardStore) {}

  private standing(): readonly MergeRecord[] {
    return [...this.rows.values()]
      .filter(row => row.state === 'stands' && counts(row.record, this.store.cards.get(row.record.old)))
      .map(row => row.record);
  }
  async of(old: TaskId) {
    const row = this.rows.get(old);
    return row === undefined
      ? undefined
      : { record: row.record, stands: this.standing().some(each => each.old === old) };
  }
  async into(id: TaskId) {
    return this.standing().filter(record => record.into === id);
  }
  async ways() {
    return this.standing().map(({ old, into }) => ({ old, into }));
  }
  async branches() {
    return this.standing().flatMap(({ old, into, branch }) =>
      branch === undefined || branch.carried ? [] : [{ old, into, branch: branch.name }],
    );
  }
  async recent(since: string) {
    return await Promise.all(
      [...this.rows.values()]
        .filter(({ record }) => record.at > since || (record.undoneAt ?? '') > since)
        .map(async ({ record }) => ({ record, stands: (await this.of(record.old))?.stands === true })),
    );
  }
}

type Store = MemoryBoardStore & TogetherStore;

/** The store in memory with the write of several tasks: held as they are, stored all or none, answered once for a request. */
const together = (
  memory: MemoryBoardStore,
  records: MemoryRecords,
  between: { hit?: (() => void) | undefined },
  focus: FakeFocus,
): Store => {
  const follow = ({ on, anchored }: MergeRecord, from: TaskId, to: TaskId): void => {
    for (const ferret of on) {
      if (focus.focused.get(ferret)?.id === from) focus.focused.set(ferret, { id: to });
      if (anchored.includes(ferret) && focus.anchors.get(ferret)?.id === from) focus.anchors.set(ferret, { id: to });
    }
  };
  const answers = new Map<string, unknown>();
  return Object.assign(memory, {
    replayed: async (stamp: WriteStamp) =>
      answers.has(stamp.requestId) ? { answer: answers.get(stamp.requestId) } : undefined,
    writeTogether: async <T>(
      ids: readonly TaskId[],
      decide: (held: ReadonlyMap<TaskId, Task>) => Promise<TogetherWrite<T>>,
      stamp?: WriteStamp,
    ): Promise<T> => {
      if (stamp !== undefined && answers.has(stamp.requestId)) {
        stamp.onReplay?.();
        return undefined as T;
      }
      const { hit } = between;
      between.hit = undefined;
      // Somebody writes between the first look at the tasks and the moment they are held.
      hit?.();
      const held = new Map(
        ids.flatMap(id => (memory.cards.has(id) ? [[id, memory.cards.get(id) as Task] as const] : [])),
      );
      const decided = await decide(held);
      if (decided.tasks.some(task => !held.has(task.id)))
        throw new BoardError('version-conflict', 'the task changed while you were writing it');
      for (const task of decided.tasks) {
        const before = held.get(task.id) as Task;
        const facts = applyEvents(factsOf(before), task.history.slice(before.history.length));
        memory.cards.set(task.id, { ...task, facts });
      }
      for (const record of decided.made ?? []) {
        records.rows.set(record.old, { record: MergeRecordSchema.parse(record), state: 'stands' });
        follow(record, record.old, record.into);
      }
      if (decided.undone !== undefined) {
        const { record } = decided.undone;
        records.rows.set(record.old, { record, state: 'undone' });
        follow(record, record.into, record.old);
      }
      if (stamp !== undefined) answers.set(stamp.requestId, decided.answer);
      return decided.result;
    },
  });
};

export const task = (id: string, over: Partial<Task> & { readonly laneId?: string } = {}): Task =>
  boardTask({ id: id as TaskId, title: `Title of ${id}`, ...over });

/** A task that waits on others: each until it is merged, unless told. */
export const waits = (...on: readonly (string | Task['dependsOn'][number])[]): Pick<Task, 'dependsOn'> => ({
  dependsOn: on.map(each => (typeof each === 'string' ? { task: { id: each as TaskId }, until: 'done-after' } : each)),
});

export const joinWorld = (tasks: readonly Task[], over: Partial<TaskMergePorts> = {}) => {
  const memory = new MemoryBoardStore(tasks);
  const records = new MemoryRecords(memory);
  const between: { hit?: (() => void) | undefined } = {};
  const parents = new FakeParents({ child: 'lead', grandchild: 'child', aide: 'stranger' });
  const focus = new FakeFocus(new Set(['lead', 'child', 'grandchild', 'stranger', 'worker', 'aide']));
  const store = together(memory, records, between, focus);
  const [told, asked, after, moved, warnings] = [
    [] as { ferret: string; text: string; key: string }[],
    [] as string[],
    [] as string[],
    [] as string[],
    [] as string[],
  ];
  let now = NOW;
  const ports: TaskMergePorts = {
    ...{ store, records, focus, parents, names: NAMES, helpers: DIRECTORY },
    together: async write => await write(),
    afterWrite: async (_caller, written) => void after.push(written.id),
    standing: async (caller, of) =>
      standingOf(caller, of, await ancestorsOf(of.owner, parents), await ancestorsOf(of.assignee ?? of.owner, parents)),
    clock: { now: () => now },
    machineId: () => MACHINE,
    projectOf: async () => PROJECT,
    ended: async () => false,
    moved: move => void moved.push(`${move.card} ${move.from} ${move.to}`),
    asks: async () => false,
    tell: async (ferret, text, key) => void told.push({ ferret, text, key }),
    askAgain: async of => {
      asked.push(of.id);
      return undefined;
    },
    changed: () => undefined,
    warn: message => void warnings.push(message),
    ...over,
  };
  const merges = new TaskMerges(ports);
  return {
    ...{ merges, ports, store: memory, records, focus, told, asked, after, moved, warnings, between },
    at: (instant: string) => {
      now = instant;
    },
    get: (id: string): Task => {
      const found = memory.cards.get(id as TaskId);
      if (found === undefined) throw new Error(`no task ${id}`);
      return found;
    },
    join: async (from: string | readonly string[], into: string, caller: BoardCaller = LEAD, requestId?: string) =>
      await merges.join(
        into as TaskId,
        { from: (typeof from === 'string' ? [from] : [...from]) as TaskId[], why: 'the same work' },
        caller,
        requestId,
      ),
    undo: async (old: string, caller: BoardCaller = LEAD, request: TaskMergeUndoRequest = {}, requestId?: string) =>
      await merges.undo(old as TaskId, request, caller, requestId),
  };
};

/** The refusal of a call, in its words. */
export const refusal = async (work: Promise<unknown>): Promise<string> => {
  try {
    await work;
  } catch (error) {
    if (error instanceof BoardError) return `${error.code}: ${error.message}`;
    throw error;
  }
  return 'it was taken';
};

/** A task without its story: what an undo must give back exactly. */
export const still = ({ history: _history, facts: _facts, ...rest }: Task) => rest;

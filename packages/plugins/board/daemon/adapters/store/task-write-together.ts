/**
 * ONE WRITE OF SEVERAL TASKS (a merge and its undo): the rows, histories and links of all of them, the records and the request row in ONE mutation,
 * committed together or not at all. It is `task-write.ts` over many tasks: the same statements, each row guarded on the version it was read at.
 *
 * The tasks are held (each task's own serial section, always taken in one order) while it is decided, so that a press of the owner's on one of them
 * waits a moment and is then judged on what stands, and is never lost to "the task changed while you were writing it".
 */
import { applyEvents, CardSchema, factsOf, type Task, type TaskId } from '../../../contract/index.ts';
import { BoardUnavailableError, type WriteStamp } from '../../lib/board/index.ts';
import type { TogetherWrite } from '../../lib/board/merge/ports.ts';
import { linkRows } from './card-rows.ts';
import { madeStatements, undoneStatements } from './merge-records.ts';
import type { TaskWriteHost } from './task-write.ts';
import { eventStatement, linkStatements, self, staleError, stampOf } from './write-parts.ts';
import { specStatements } from './work-rows.ts';

type Loaded = NonNullable<Awaited<ReturnType<TaskWriteHost['load']>>>;

/** Runs `work` with every one of these tasks held. The one order of the ids is what keeps two such writes from waiting on each other. */
const holding = async <T>(host: TaskWriteHost, ids: readonly TaskId[], work: () => Promise<T>): Promise<T> => {
  const [first, ...rest] = ids;
  return first === undefined
    ? await work()
    : await host.serial.run(`board:card:${first}`, async () => await holding(host, rest, work));
};

/** The task as it is stored after its new events: the facts move forward from the ones it was read with. */
const storedAs = (next: Task, before: Task): { readonly task: Task; readonly added: Task['history'] } => {
  const parsed = CardSchema.parse(next);
  const known = before.history;
  if (
    parsed.history.length < known.length ||
    known.some((event, at) => JSON.stringify(event) !== JSON.stringify(parsed.history[at]))
  )
    throw new BoardUnavailableError(`a write to ${next.id} rewrote history that was already stored`);
  const added = parsed.history.slice(known.length);
  return { task: { ...parsed, facts: applyEvents(factsOf(before), added) }, added };
};

export const writeTogether = async <T>(
  host: TaskWriteHost,
  ids: readonly TaskId[],
  decide: (held: ReadonlyMap<TaskId, Task>) => Promise<TogetherWrite<T>>,
  stamp: WriteStamp | undefined,
  replayed: (stamp: WriteStamp) => Promise<boolean>,
): Promise<T> =>
  await holding(host, [...new Set(ids)].sort(), async () => {
    if (stamp !== undefined && (await replayed(stamp))) {
      stamp.onReplay?.();
      return undefined as T;
    }
    const held = new Map<TaskId, Loaded>();
    for (const id of new Set(ids)) {
      const loaded = await host.load(id);
      if (loaded !== undefined) held.set(id, loaded);
    }
    const decided = await decide(new Map([...held].map(([id, { task }]) => [id, task])));
    const statements: { sql: string; params?: readonly unknown[]; expectChanges?: number }[] = [];
    const guards: { readonly task: Task; readonly depthAt: number | undefined }[] = [];
    const written: { readonly task: Task; readonly before: Task }[] = [];
    for (const next of decided.tasks) {
      const loaded = held.get(next.id);
      // It came into it after the tasks were named: the caller reads again and holds it too.
      if (loaded === undefined) throw staleError();
      const { task, added } = storedAs(next, loaded.task);
      const links = linkRows(task, host.local);
      const same = JSON.stringify(linkRows(loaded.task, host.local)) === JSON.stringify(links);
      statements.push(
        ...host.cardStatements(task, loaded),
        ...specStatements(task, loaded.task),
        ...added.map(eventStatement(task.id)),
        ...(same ? [] : linkStatements(task.id, links)),
      );
      written.push({ task, before: loaded.task });
    }
    // Every row stands before the depth of any is looked at: halfway through, a tree can look deeper than the one that comes out.
    for (const { task, before } of written) {
      const tree = host.tree.statements(task, before, statements.length);
      statements.push(...tree.statements);
      guards.push({ task, depthAt: tree.depthAt });
    }
    const [head] = written;
    if (head === undefined) throw new BoardUnavailableError('a write of several tasks named none');
    for (const record of decided.made ?? []) statements.push(...madeStatements(record));
    if (decided.undone !== undefined) statements.push(...undoneStatements(decided.undone.record, decided.undone.at));
    const version = (held.get(head.task.id)?.version ?? 0) + 1;
    const sent = await host.db.mutate({
      request:
        stamp === undefined
          ? self(
              `together:${written.map(each => `${each.task.id}.${String(held.get(each.task.id)?.version ?? 0)}`).join(',')}`,
            )
          : stampOf(stamp, { id: head.task.id, version, answer: decided.answer }),
      statements,
      changes: written.map(({ task }) => ({ entity: 'card', id: task.id, tombstone: false })),
    });
    for (const each of guards) await host.tree.refuse(sent, each.task, each.depthAt);
    if (host.unwrap(sent).replayed) throw staleError();
    for (const { task, before } of written) await host.wrote(task, before);
    return decided.result;
  });

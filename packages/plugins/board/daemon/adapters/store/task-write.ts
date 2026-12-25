/**
 * ONE TASK WRITE, as the store makes it: the read-decide-write of a task inside its serial section, with the ids a write
 * reserves for the tasks it creates and every statement in ONE mutation (the task, its history, its links, the new tasks,
 * the counters and the request row) — committed together or not at all.
 *
 * It is a function over what the store hands it (its database, its serial, its loaders), so the store keeps the reads and
 * this file keeps the write.
 */
import {
  applyEvents,
  CardSchema,
  factsFromHistory,
  factsOf,
  type Task,
  type TaskId,
  TASK_KIND_PREFIX,
} from '../../../contract/index.ts';
import type { DbResult } from '@ferretry/kernel/worker-db';
import {
  BoardUnavailableError,
  type BoardWrite,
  type WriteGuard,
  type WriteOptions,
  type WriteStamp,
} from '../../lib/board/index.ts';
import type { SerialRun } from '../../lib/projects/serial.ts';
import type { BoardDb } from './lazy-db.ts';
import { linkRows, type Locality } from './card-rows.ts';
import { revisionGuard } from './revision-guard.ts';
import { specStatements } from './work-rows.ts';
import type { WorkTree } from './work-tree.ts';
import { counterStatement, eventStatement, linkStatements, self, stampOf, staleError } from './write-parts.ts';

/** The highest number a counter may reach: past it ids are exhausted. */
export const MAX_COUNTER = 999_999_999;

/** A card as it was read: the task and the version the write is guarded on. */
interface WriteLoaded {
  readonly task: Task;
  readonly version: number;
  readonly closedAt: string | null;
}

/** What a write takes of the store: its database, its section runner and the reads and statements only it can make. */
export interface TaskWriteHost {
  readonly db: BoardDb;
  readonly serial: SerialRun;
  readonly local: Locality;
  readonly tree: WorkTree;
  readonly load: (id: TaskId) => Promise<WriteLoaded | undefined>;
  readonly nextOf: (prefix: string) => Promise<number>;
  readonly cardStatements: (
    task: Task,
    loaded: WriteLoaded | undefined,
  ) => readonly { readonly sql: string; readonly params?: readonly unknown[]; readonly expectChanges?: number }[];
  readonly unwrap: <V>(result: DbResult<V>) => V;
  /** A write committed: `task` was stored over `before` (undefined for a new one); told after the commit, never failing it. */
  readonly wrote: (task: Task, before: Task | undefined) => Promise<void>;
}

interface Reserved {
  readonly id: TaskId;
  readonly prefix: string;
  readonly next: number;
}

type Decide<T> = (current: Task | undefined, reserved: readonly TaskId[]) => Promise<BoardWrite<T>>;

/**
 * Ids are reserved under the counters' own section, taken inside the task's (never the other way round), and held to the
 * end of the mutation: no create can take the same number between the read and the insert.
 */
export const writeTask = async <T>(
  host: TaskWriteHost,
  id: TaskId,
  decide: Decide<T>,
  stamp: WriteStamp | undefined,
  options: WriteOptions,
  guard: WriteGuard,
): Promise<T> => {
  const creates = options.creates ?? [];
  if (creates.length === 0) return await writeHeld(host, id, decide, stamp, [], guard);
  return await host.serial.run('board:counters', async () => {
    const counted = new Map<string, number>();
    const reserved: Reserved[] = [];
    for (const kind of creates) {
      const prefix = TASK_KIND_PREFIX[kind];
      const next = counted.get(prefix) ?? (await host.nextOf(prefix));
      if (next > MAX_COUNTER) throw new BoardUnavailableError(`the ${prefix} id counter is exhausted`);
      counted.set(prefix, next + 1);
      reserved.push({ id: `${prefix}${next}` as TaskId, prefix, next });
    }
    return await writeHeld(host, id, decide, stamp, reserved, guard);
  });
};

/** The body of {@link writeTask}, inside the task's section (and the counters', when it reserved ids). */
const writeHeld = async <T>(
  host: TaskWriteHost,
  id: TaskId,
  decide: Decide<T>,
  stamp: WriteStamp | undefined,
  reserved: readonly Reserved[],
  guard: WriteGuard,
): Promise<T> => {
  const loaded = await host.load(id);
  const decision = await decide(
    loaded?.task,
    reserved.map(each => each.id),
  );
  const born = decision.created ?? [];
  if (decision.task === null) {
    if (born.length > 0) throw new BoardUnavailableError(`a write to ${id} created tasks and stored nothing`);
    return decision.result;
  }
  if (decision.task.id !== id) throw new BoardUnavailableError(`a write to ${id} tried to store ${decision.task.id}`);
  if (born.length !== reserved.length || reserved.some((each, at) => born[at]?.id !== each.id))
    throw new BoardUnavailableError(`a write to ${id} did not create exactly the tasks it reserved`);
  const parsed = CardSchema.parse(decision.task);
  const known = loaded?.task.history ?? [];
  if (
    parsed.history.length < known.length ||
    known.some((event, index) => JSON.stringify(event) !== JSON.stringify(parsed.history[index]))
  )
    throw new BoardUnavailableError(`a write to ${id} rewrote history that was already stored`);
  // The facts the card keeps move forward with the events this write adds, from the facts it was read with: never
  // from a caller's copy, and never from the window.
  const added = parsed.history.slice(known.length);
  const task: Task = {
    ...parsed,
    facts: applyEvents(loaded === undefined ? factsFromHistory([]) : factsOf(loaded.task), added),
  };
  const links = linkRows(task, host.local);
  const linksChanged =
    loaded === undefined || JSON.stringify(linkRows(loaded.task, host.local)) !== JSON.stringify(links);
  const version = (loaded?.version ?? 0) + 1;
  // The daemon's own write is named by the card and the version it moves from: deterministic, never random.
  const request =
    stamp === undefined
      ? self(`write:${id}:v${version}`)
      : stampOf(stamp, { id, version, ...(decision.answer === undefined ? {} : { answer: decision.answer }) });
  const counters = reserved.map(each => counterStatement(each.prefix, each.next));
  const approval = decision.moneyApproval;
  const own = [
    ...host.cardStatements(task, loaded),
    ...specStatements(task, loaded?.task),
    ...(approval === undefined
      ? []
      : [
          {
            sql: 'INSERT INTO work_money_approvals (task_id, spec_version, spec_digest, usd, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (task_id, spec_version, spec_digest) DO UPDATE SET usd = excluded.usd, at = excluded.at',
            params: [id, approval.version, approval.digest, approval.usd, approval.at],
          },
        ]),
  ];
  // The board is still at the counter the decision read it at, or nothing below is stored.
  const held = guard.revision === undefined ? [] : [revisionGuard(id, guard.revision)];
  const tree = host.tree.statements(task, loaded?.task, held.length + counters.length + own.length);
  const statements = [
    ...held,
    ...counters,
    ...own,
    ...tree.statements,
    ...added.map(eventStatement(id)),
    ...(linksChanged ? linkStatements(id, links) : []),
  ];
  const guards: { readonly task: Task; readonly depthAt: number | undefined }[] = [{ task, depthAt: tree.depthAt }];
  for (const each of born) {
    const checked = CardSchema.parse(each);
    const child: Task = { ...checked, facts: factsFromHistory(checked.history) };
    const childOwn = [...host.cardStatements(child, undefined), ...specStatements(child, undefined)];
    const childTree = host.tree.statements(child, undefined, statements.length + childOwn.length);
    statements.push(
      ...childOwn,
      ...childTree.statements,
      ...child.history.map(eventStatement(child.id)),
      ...linkStatements(child.id, linkRows(child, host.local)).slice(1),
    );
    guards.push({ task: child, depthAt: childTree.depthAt });
  }
  const sent = await host.db.mutate({
    request,
    statements,
    changes: [id, ...born.map(each => each.id)].map(each => ({ entity: 'card', id: each, tombstone: false })),
  });
  for (const each of guards) await host.tree.refuse(sent, each.task, each.depthAt);
  // The request was already answered (a stamp raced its own probe): nothing was written, and none of it is ours to report.
  const answer = host.unwrap(sent);
  if (answer.replayed) throw staleError();
  // The write committed: the guard hears its version, then the topic wake sees every card it stored (the born ones too).
  guard.committed?.(answer.version);
  await host.wrote(task, loaded?.task);
  for (const each of guards.slice(1)) await host.wrote(each.task, undefined);
  return decision.result;
};

import { AskIdSchema, type AskRef, digestOf } from '../../../contract/v2/index.ts';
import { unwrap } from '../store/ports.ts';
import { idNumber, idText } from '../store/rows.ts';
import { insertMessage } from '../store/statements.ts';
import {
  archiveTopic,
  clearVerifyMark,
  clearVerifyPending,
  markVerifyPending,
  planDueTopics,
  planVerifyPending,
  wakeTopic,
} from './statements.ts';
import { closedOf } from './closing.ts';
import { endOf, joinFactOf } from './joining.ts';
import { mark, newMark, numberOf } from './service-parts.ts';
import { type TopicsContext, topicsOff } from './context.ts';

/** Topics no open agenda holds, nothing runs on, and whose last agenda closed at or before `cutoff`. */
export async function dueTopics(
  ctx: TopicsContext,
  cutoff: string,
  limit: number,
): Promise<readonly { readonly id: string; readonly at: string; readonly version: number }[]> {
  // While topics are off nothing is archived: a topic no one can see is not put away, and it is all there when topics are on again.
  if (topicsOff(ctx)) return [];
  const rows = await ctx.deps.store.rows<{ id: number; due: string; version: number }>(planDueTopics(cutoff, limit));
  return rows.map(row => ({ id: idText(row.id), at: row.due, version: row.version }));
}

/**
 * Finishes the archives a crash interrupted: ONLY the rows still marked `verify_pending` (the archive's own transaction wrote the mark,
 * the second activity read clears it), never an age. A marked topic with live work comes back (with its note); one with none is cleared and
 * stays archived; one whose activity cannot be read stays archived AND marked and the pass carries on to the next row (one topic whose
 * read keeps failing never starves the rest; it is asked again next time). Reconciling twice changes nothing. One indexed read when
 * nothing is marked.
 */
export async function reconcileArchivedTopics(ctx: TopicsContext): Promise<void> {
  if (topicsOff(ctx)) return;
  let after = 0;
  for (;;) {
    const rows = await ctx.deps.store.rows<{ id: number; mark: string }>(planVerifyPending(after));
    for (const row of rows) {
      await verifyArchived(ctx, row.id, row.mark);
      after = row.id;
    }
    if (rows.length < 200) return;
  }
}

export async function isTopic(ctx: TopicsContext, id: string): Promise<boolean> {
  const parsed = AskIdSchema.safeParse(id);
  return parsed.success && (await ctx.deps.store.ask(idNumber(parsed.data)))?.kind === 'topic';
}

/**
 * Archives ONE topic, only when nothing runs on it, in one optimistic pass with ONE guarded check. The owners of running things are
 * asked at this moment by the topic's machine-wide ask id (a count, never a cache): the Board's open tasks AND the Loops watches
 * still active, counted by their card's effective topic whatever lane the card is in. An owner that cannot answer keeps the topic.
 * The write itself decides again in its own transaction against what the job SAW (`version`, the age `cutoff`): a topic written, or
 * given an open agenda, or whose last agenda closed after the listing, changes no row and is left alone. Then the activity is read
 * ONCE MORE: a task or watch that attached between the first read and the write brings the topic back at once (`in_use`).
 */
export async function archiveTopicNow(
  ctx: TopicsContext,
  id: string,
  cutoff: string,
  version?: number,
): Promise<'archived' | 'already' | 'gone' | 'in_use'> {
  // Declined while off, and listed again once on (`in_use` is the answer for a topic that is not to be archived now).
  if (topicsOff(ctx)) return 'in_use';
  const parsed = AskIdSchema.safeParse(id);
  const row = parsed.success ? await ctx.deps.store.ask(idNumber(parsed.data)) : undefined;
  if (row === undefined || row.kind !== 'topic') return 'gone';
  if (row.state === 'archived') return 'already';
  // The topic as the listing saw it: one that moved since (or whose version is not the listed one) waits for a new listing.
  if ((version ?? row.version) !== row.version || !(await topicIdle(ctx, row.id))) return 'in_use';
  const at = ctx.deps.clock.now();
  const tag = newMark(at);
  const done = await ctx.deps.store.commit({
    request: {
      caller: 'asks',
      requestId: `archive-topic:${id}:v${row.version}`,
      digest: digestOf('archive-topic', id),
      result: '{}',
    },
    statements: [archiveTopic(row.id, at, cutoff, version ?? row.version), markVerifyPending(row.id, tag)],
    changes: [mark(row.id)],
  });
  if (!done.ok && done.error.kind === 'stale') return 'in_use';
  unwrap(done);
  ctx.deps.publish.changed({ ask: idText(row.id) });
  return (await verifyArchived(ctx, row.id, tag)) === 'reopened' ? 'in_use' : 'archived';
}

/**
 * Something that may run on this topic changed (a task moved, reopened, was put on it, a watch started): a topic that is archived
 * AND has something running is open again (nothing was deleted). A topic that is open, one nothing runs on (a task that just
 * closed) and an id that is no topic are left alone. ONE rule wakes an archived topic from what runs on it: only a `busy` answer. An
 * answer that cannot be read (an owner restarting, upgrading or off) leaves it archived and marks it, so the reconcile pass re-reads it
 * and reopens it only if work is really there. What the owner of the thing calls after it stored the change, for the topic
 * the thing was on before and the one it is on now: it need not know which of them gained work.
 */
export async function touch(ctx: TopicsContext, ref: AskRef): Promise<void> {
  const id = numberOf(ref);
  const row = await ctx.deps.store.ask(id);
  if (row?.kind !== 'topic' || row.state !== 'archived') return;
  // A topic that was closed or deleted is not woken by work that only moves, and owes no second look.
  if ((await closedOf(ctx, row)) !== undefined) return;
  // A joined topic is never woken (its version would move and end the join): the work on it counts for the END of its chain.
  if ((await joinFactOf(ctx, row)) !== undefined) return await touch(ctx, idText(await endOf(ctx, id)));
  const seen = await topicActivityOf(ctx, id);
  if (seen === 'busy') await wakeTopicOf(ctx, id);
  else if (seen === 'unknown') await oweTopic(ctx, id);
}

/** The activity read of an archived topic is owed: marked (the reconcile pass reads it again), never reopened. */
async function oweTopic(ctx: TopicsContext, id: number): Promise<void> {
  const tag = newMark(ctx.deps.clock.now());
  unwrap(
    await ctx.deps.store.commit({
      request: {
        caller: 'asks',
        requestId: `owe-topic:${idText(id)}:${tag}`,
        digest: digestOf('owe-topic', idText(id)),
        result: '{}',
      },
      statements: [markVerifyPending(id, tag)],
      changes: [],
    }),
  );
}

/** Nothing runs on the topic (a count of zero from BOTH owners); an owner that cannot say is "still running". */
async function topicIdle(ctx: TopicsContext, id: number): Promise<boolean> {
  return (await topicActivityOf(ctx, id)) === 'idle';
}

/** What runs on the topic: work, none, or unknown (an owner that is off or whose read failed). */
async function topicActivityOf(ctx: TopicsContext, id: number): Promise<'busy' | 'idle' | 'unknown'> {
  const board = ctx.deps.activity('board');
  const loops = ctx.deps.activity('loops');
  if (board === 'unavailable' || loops === 'unavailable') return 'unknown';
  try {
    return (await board.runningOn(idText(id), await loops.active())) === 0 ? 'idle' : 'busy';
  } catch {
    return 'unknown';
  }
}

/**
 * The second activity read of an archive, and what follows from it: work attached meanwhile brings the topic back (`reopened`); none
 * clears THE MARK THIS READ WAS GIVEN (`archived`; a mark a concurrent touch wrote since stays for the next pass); an unreadable answer
 * leaves the topic archived and marked, never reopened (`unknown`).
 */
async function verifyArchived(
  ctx: TopicsContext,
  id: number,
  tag: string,
): Promise<'archived' | 'reopened' | 'unknown'> {
  const topic = await ctx.deps.store.ask(id);
  // Closed or deleted (by the owner or a ferret): a task that only moves never wakes it, and its mark is cleared at once (the close does that too).
  if (topic !== undefined && (await closedOf(ctx, topic)) !== undefined) {
    unwrap(
      await ctx.deps.store.commit({
        request: {
          caller: 'asks',
          requestId: `verify-topic:${idText(id)}:${tag}`,
          digest: digestOf('verify-topic', idText(id)),
          result: '{}',
        },
        statements: [clearVerifyMark(id, tag)],
        changes: [],
      }),
    );
    return 'archived';
  }
  // A joined topic is never woken: its mark is cleared and the work on it counts for the END of its chain.
  if (topic !== undefined && (await joinFactOf(ctx, topic)) !== undefined) {
    unwrap(
      await ctx.deps.store.commit({
        request: {
          caller: 'asks',
          requestId: `verify-topic:${idText(id)}:${tag}`,
          digest: digestOf('verify-topic', idText(id)),
          result: '{}',
        },
        statements: [clearVerifyMark(id, tag)],
        changes: [],
      }),
    );
    await touch(ctx, idText(await endOf(ctx, id)));
    return 'archived';
  }
  const seen = await topicActivityOf(ctx, id);
  if (seen === 'busy') {
    await wakeTopicOf(ctx, id);
    return 'reopened';
  }
  if (seen === 'unknown') return 'unknown';
  unwrap(
    await ctx.deps.store.commit({
      request: {
        caller: 'asks',
        requestId: `verify-topic:${idText(id)}:${tag}`,
        digest: digestOf('verify-topic', idText(id)),
        result: '{}',
      },
      statements: [clearVerifyMark(id, tag)],
      changes: [],
    }),
  );
  return 'archived';
}

/** Brings an archived topic back (one stamp per archive: the version it was archived at). */
async function wakeTopicOf(ctx: TopicsContext, id: number): Promise<void> {
  const row = await ctx.deps.store.ask(id);
  if (row?.kind !== 'topic' || row.state !== 'archived') return;
  if ((await closedOf(ctx, row)) !== undefined) return;
  if ((await joinFactOf(ctx, row)) !== undefined) return await wakeTopicOf(ctx, await endOf(ctx, id));
  const done = await ctx.deps.store.commit({
    request: {
      caller: 'asks',
      requestId: `wake-topic:${idText(id)}:v${row.version}`,
      digest: digestOf('wake-topic', idText(id)),
      result: '{}',
    },
    statements: [
      wakeTopic(id, ctx.deps.clock.now()),
      clearVerifyPending(id),
      insertMessage(id, 'daemon', 'Topic reopened: it still has work.', ctx.deps.clock.now()),
    ],
    changes: [mark(id)],
  });
  if (!done.ok && done.error.kind === 'stale') return;
  if (!unwrap(done).replayed) ctx.deps.publish.changed({ ask: idText(id) });
}

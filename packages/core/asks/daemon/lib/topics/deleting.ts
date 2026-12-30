/**
 * DELETING A TOPIC (the owner, 2026-12-29: "allow them to ... delete topics"). A deleted topic is out of every list at once and can be brought
 * back for 30 days (`fy topic open`, the Undo on its line); after that the clean-up takes it for good. Deleting NEVER deletes an item, a task or
 * an answer: they stand without a topic and go back with it.
 *
 * The topic's row stays `archived` (the one word every build reads) and one line of kind `deleted` is written in the SAME commit
 * (`tidy.ts`). An older build ignores the line and shows an ordinary archived topic again: nothing lost, nothing opened, no crash.
 * A line counts only while the topic is still at the version the delete made, so a write by anybody after it ends the hiding by itself.
 *
 * A ferret may not delete (like close): a topic the program still waits on (a plan, a design, a watch: an open question the program raised),
 * and none that something was joined into while that can still be undone. The owner is refused only the second.
 */
import { type AskRef, AskRefusedError, digestOf } from '../../../contract/v2/index.ts';
import { unwrap } from '../store/ports.ts';
import { idText } from '../store/rows.ts';
import type { Statement } from '@ferretry/kernel/worker-db';
import { mayTidy } from './closing.ts';
import type { TopicsContext } from './context.ts';
import { mark, numberOf } from './service-parts.ts';
import { insertTidy } from './tidy.ts';

/** True while a delete line of this topic is live: not taken back, not past its day, the topic still at the version the delete made. */
export const deletedLiveSql = (table: string, now: string): { readonly sql: string; readonly params: string[] } => ({
  sql: `EXISTS (SELECT 1 FROM ask_tidy d WHERE d.ask_id = ${table}.id AND d.kind = 'deleted' AND d.undone_at IS NULL AND d.until > ? AND d.v = ${table}.version)`,
  params: [now],
});

/** Whether this topic stands deleted now. */
export async function isDeleted(ctx: TopicsContext, id: number, version: number): Promise<boolean> {
  const rows = await ctx.deps.store.rows<{ n: number }>({
    sql: "SELECT 1 AS n FROM ask_tidy WHERE ask_id = ? AND kind = 'deleted' AND undone_at IS NULL AND until > ? AND v = ? LIMIT 1",
    params: [id, ctx.deps.clock.now(), version],
  });
  return rows.length > 0;
}

/** The open questions the PROGRAM raised on this topic (a plan, a design, a watch): a ferret leaves them a place, so it may not delete it. */
const programWaits = async (ctx: TopicsContext, topic: number): Promise<boolean> =>
  (
    await ctx.deps.store.rows<{ n: number }>({
      sql: `SELECT 1 AS n FROM ask_objects c INDEXED BY ask_objects_topic JOIN asks a ON a.id = c.ask_id
              WHERE c.topic_id = ? AND a.state = 'open' AND a.raised_by = 'daemon' LIMIT 1`,
      params: [topic],
    })
  ).length > 0;

/** Something joined into this topic that Undo can still take back. */
const joinedInto = async (ctx: TopicsContext, topic: number): Promise<boolean> =>
  (
    await ctx.deps.store.rows<{ n: number }>({
      sql: "SELECT 1 AS n FROM ask_tidy WHERE into_ask_id = ? AND kind = 'joined' AND undone_at IS NULL AND until > ? LIMIT 1",
      params: [topic, ctx.deps.clock.now()],
    })
  ).length > 0;

/** Deletes the topic `ref`: the owner's or a lead ferret's (`mayTidy`). A deleted or missing one answers `deleted: false`. */
export async function deleteTopic(
  ctx: TopicsContext,
  by: string,
  ref: AskRef,
  why: string | undefined,
): Promise<{ readonly deleted: boolean }> {
  const row = await ctx.deps.store.ask(numberOf(ref));
  if (row?.kind !== 'topic') throw new AskRefusedError(`${ref} is no topic`, 'not-found');
  const ferret = await mayTidy(ctx, by, row, 'Deleting a topic', why);
  if (await isDeleted(ctx, row.id, row.version)) return { deleted: false };
  if (await joinedInto(ctx, row.id))
    throw new AskRefusedError(
      `${ref} has something joined into it that can still be taken back: take that back first`,
      'invalid',
    );
  if (ferret !== undefined && (await programWaits(ctx, row.id)))
    throw new AskRefusedError(
      `${ref} holds a question the program waits on (a plan, a design or a watch): only the owner deletes it`,
      'invalid',
    );
  const at = ctx.deps.clock.now();
  const name = ferret === undefined ? 'the owner' : ((await ctx.deps.nameOf?.(ferret)) ?? 'a ferret');
  const statements: Statement[] = [
    {
      sql: `UPDATE asks SET state = 'archived', closed_at = ?, version = version + 1
            WHERE id = ? AND kind = 'topic' AND state IN ('open', 'archived') AND version = ?`,
      params: [at, row.id, row.version],
      expectChanges: 1,
    },
    // A delete owes no second look: an older build's look at the start would wake it.
    { sql: 'UPDATE ask_objects SET verify_pending = NULL WHERE ask_id = ?', params: [row.id] },
    insertTidy({
      ask: row.id,
      kind: 'deleted',
      what: 'topic',
      by,
      byName: name,
      ...(why === undefined || why.trim() === '' ? {} : { why: why.trim() }),
      at,
      v: row.version + 1,
    }),
  ];
  const done = await ctx.deps.store.commit({
    request: {
      caller: 'asks',
      requestId: `delete-topic:${ref}:v${row.version}`,
      digest: digestOf('delete-topic', ref),
      result: '{}',
    },
    statements,
    changes: [mark(row.id)],
  });
  if (!done.ok && done.error.kind === 'stale')
    throw new AskRefusedError(`${ref} changed while it was deleted: read it again`, 'stale');
  if (!unwrap(done).replayed) ctx.deps.publish.changed({ ask: idText(row.id) });
  return { deleted: true };
}

/**
 * A page of topics without the ones that stand deleted: one read of the lines for the page's ids. A page may come back shorter than asked
 * (its cursor still goes on), never with a deleted topic in it.
 */
export async function withoutDeleted<T extends { readonly rows: readonly { readonly id: string }[] }>(
  ctx: TopicsContext,
  page: T,
): Promise<T> {
  const numbers = page.rows.map(row => numberOf(row.id as never));
  if (numbers.length === 0) return page;
  const marks = numbers.map(() => '?').join(',');
  const lines = await ctx.deps.store.rows<{ ask_id: number; v: number }>({
    sql: `SELECT ask_id, v FROM ask_tidy WHERE kind = 'deleted' AND undone_at IS NULL AND until > ? AND ask_id IN (${marks})`,
    params: [ctx.deps.clock.now(), ...numbers],
  });
  if (lines.length === 0) return page;
  const asks = await Promise.all(
    lines.map(async line => [line.ask_id, await ctx.deps.store.ask(line.ask_id)] as const),
  );
  const hidden = new Set(
    asks
      .filter(([id, ask]) => ask !== undefined && lines.some(l => l.ask_id === id && l.v === ask.version))
      .map(([id]) => id),
  );
  return { ...page, rows: page.rows.filter(row => !hidden.has(numberOf(row.id as never))) };
}

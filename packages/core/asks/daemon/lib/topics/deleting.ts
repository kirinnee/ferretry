/**
 * DELETING A TOPIC (the owner, 2026-12-29: "allow them to ... delete topics"). A deleted topic is out of every list at once and can be brought
 * back for 30 days (`fy topic open`, the Undo on its line). Deleting NEVER deletes an item, a task or an answer: they stand without a topic and
 * go back with it. Bytes of a topic past its day stay in the store, out of reach of every list.
 *
 * The topic's row stays `archived` (the one word every build reads) and the fact `tidy` (kind `deleted`, `tidy.ts`) is written in the SAME commit
 * into its newest words row: no table. An older build ignores the key and shows an ordinary archived topic again: nothing lost, nothing
 * opened, no crash. The fact counts only while the topic is still at the version the delete made, so a write by anybody after it ends the hiding.
 *
 * A ferret may not delete a topic the program still waits on (a plan, a design, a watch: an open question the program raised), and nobody a
 * topic something was joined into while that can still be taken back.
 */
import { type AskRef, AskForbiddenError, AskRefusedError, digestOf } from '../../../contract/v2/index.ts';
import type { Statement } from '@ferretry/kernel/worker-db';
import { unwrap } from '../store/ports.ts';
import { idText } from '../store/rows.ts';
import { type ClosedFact, closedFactStatement, closedOf, mayTidy } from './closing.ts';
import type { TopicsContext } from './context.ts';
import { mark, numberOf } from './service-parts.ts';
import { joinedIntoLive } from './joining.ts';
import { noOthersQuestionGuard, refuseIfOthersQuestion } from './other-questions.ts';
import { tidyFact, tidyFactOf, tidyFactsOf, writeTidy } from './tidy.ts';

/** The open questions the PROGRAM raised on this topic (a plan, a design, a watch): a ferret leaves them a place, so it may not delete it. */
const programWaits = async (ctx: TopicsContext, topic: number): Promise<boolean> =>
  (
    await ctx.deps.store.rows<{ n: number }>({
      sql: `SELECT 1 AS n FROM ask_objects c INDEXED BY ask_objects_topic JOIN asks a ON a.id = c.ask_id
              WHERE c.topic_id = ? AND a.state = 'open' AND a.raised_by = 'daemon' LIMIT 1`,
      params: [topic],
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
  if ((await tidyFactOf(ctx, row.id))?.kind === 'deleted') return { deleted: false };
  // What the owner closed himself, a ferret does not delete: the delete would move the version and end his close, and a ferret could then open it.
  if (
    ferret !== undefined &&
    (await closedOf(ctx, row))?.by === 'owner' &&
    (await closedOf(ctx, row))?.deleted !== true
  )
    throw new AskForbiddenError(`${ref} was closed by the owner: only the owner takes it further`);
  if (await joinedIntoLive(ctx, row.id))
    throw new AskRefusedError(
      `${ref} has something joined into it that can still be taken back: take that back first`,
      'invalid',
    );
  if (ferret !== undefined && (await programWaits(ctx, row.id)))
    throw new AskRefusedError(
      `${ref} holds a question the program waits on (a plan, a design or a watch): the answer comes first; fy topic close ${ref} puts the topic away and the question stays`,
      'invalid',
    );
  const mine =
    ferret === undefined ? undefined : await refuseIfOthersQuestion(ctx, row.id, ferret, row.from_ferret ?? undefined);
  const at = ctx.deps.clock.now();
  const name = ferret === undefined ? 'the owner' : ((await ctx.deps.nameOf?.(ferret)) ?? 'a ferret');
  const shutFact: ClosedFact = {
    v: row.version + 1,
    by: 'owner',
    name,
    ...(ferret === undefined ? {} : { ferret }),
    deleted: true,
    at,
    ...(why === undefined || why.trim() === '' ? {} : { why: why.trim() }),
  };
  const statements: Statement[] = [
    ...(mine === undefined ? [] : [noOthersQuestionGuard(row.id, mine)]),
    {
      sql: `UPDATE asks SET state = 'archived', closed_at = ?, version = version + 1
            WHERE id = ? AND kind = 'topic' AND state IN ('open', 'archived') AND version = ?`,
      params: [at, row.id, row.version],
      expectChanges: 1,
    },
    // A delete owes no second look: an older build's look at the start would wake it.
    { sql: 'UPDATE ask_objects SET verify_pending = NULL WHERE ask_id = ?', params: [row.id] },
    // Shut like a topic the owner closed: the wake guard reads this fact, so no item and no part of the machine opens it again by accident.
    closedFactStatement(row.id, shutFact),
    writeTidy(
      row.id,
      tidyFact({
        kind: 'deleted',
        what: 'topic',
        by: ferret ?? 'owner',
        byName: name,
        ...(why === undefined || why.trim() === '' ? {} : { why: why.trim() }),
        at,
        v: row.version + 1,
      }),
    ),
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
  if (!done.ok && done.error.kind === 'stale') {
    if (ferret !== undefined) await refuseIfOthersQuestion(ctx, row.id, ferret, row.from_ferret ?? undefined);
    throw new AskRefusedError(`${ref} changed while it was deleted: read it again`, 'stale');
  }
  if (!unwrap(done).replayed) ctx.deps.publish.changed({ ask: idText(row.id) });
  return { deleted: true };
}

/**
 * A page of topics without the ones that stand deleted: one read of the facts for the page's ids. A page may come back shorter than asked (its
 * cursor still goes on), never with a deleted topic in it.
 */
export async function withoutDeleted<T extends { readonly rows: readonly { readonly id: string }[] }>(
  ctx: TopicsContext,
  page: T,
): Promise<T> {
  const found = await tidyFactsOf(
    ctx,
    page.rows.map(row => numberOf(row.id as never)),
  );
  const hidden = new Set([...found].filter(([, fact]) => fact.kind === 'deleted').map(([id]) => id));
  return hidden.size === 0 ? page : { ...page, rows: page.rows.filter(row => !hidden.has(numberOf(row.id as never))) };
}

/**
 * CLOSING A TOPIC (the owner, 2026-12-26: "allow topics to be closed"). A closed topic is ARCHIVED (the one word every build reads) with a
 * FACT beside it: who closed it, why and when. The fact is ONE key, `closed`, in the NEWEST `ask_versions` row's content (no new row, no
 * column, nothing in the topic's own words), and it counts only while the topic is archived AND still at the version the closing made
 * (`closed.v = asks.version`): an older build that wakes the topic and archives it again moves the version, so the old fact dies by itself.
 *
 * What wakes an archived topic is ONE guard, `wakeTopic`'s SQL (the SQL of `wakeTopic` (statements.ts)): a topic the OWNER closed stays shut, whoever
 * writes, and a close that lands between somebody's read and write wins too. A write of the topic's own words has its own check in `decide`.
 */
import {
  type AskId,
  type AskRef,
  AskRefusedError,
  digestOf,
  isOwner,
  requireOwner,
} from '../../../contract/v2/index.ts';
import { unwrap } from '../store/ports.ts';
import { type AskDb, idText } from '../store/rows.ts';
import type { Plan } from '../store/queries.ts';
import type { Statement } from '@ferretry/kernel/worker-db';
import { mark, numberOf } from './service-parts.ts';
import type { TopicsContext } from './context.ts';

/** The fact. `by` is who closed it; `name` is how the sentences say so. */
export interface ClosedFact {
  /** The asks.version the closing made. */
  readonly v: number;
  readonly by: 'owner' | 'ferret';
  readonly name: string;
  readonly why?: string;
  readonly at: string;
}

/**
 * The fact in the text the query above returns (`{"closed": …}`, always valid JSON because SQLite made it), or `undefined`: a row with no
 * fact (`closed` is null) or one of a wrong shape counts as no fact at all.
 */
function closedFactOf(contentJson: string | null | undefined): ClosedFact | undefined {
  const found = (JSON.parse(contentJson ?? '{}') as { closed?: Partial<ClosedFact> | null }).closed;
  const shaped =
    found !== undefined &&
    found !== null &&
    typeof found.v === 'number' &&
    typeof found.at === 'string' &&
    (found.by === 'owner' || found.by === 'ferret');
  if (!shaped) return undefined;
  return {
    v: found.v as number,
    by: found.by as 'owner' | 'ferret',
    name: typeof found.name === 'string' ? found.name : found.by === 'owner' ? 'the owner' : 'its ferret',
    at: found.at as string,
    ...(typeof found.why === 'string' && found.why !== '' ? { why: found.why } : {}),
  };
}

/** The newest version row's content: where the fact lives. */
const newestContent = (id: number): Plan => ({
  // Only the fact: a topic's words may weigh 400,000 characters and a page read answers at most 256 KiB.
  sql: "SELECT CASE WHEN json_valid(content_json) THEN json_object('closed', json(json_extract(content_json, '$.closed'))) ELSE '{}' END AS content_json FROM ask_versions WHERE ask_id = ? ORDER BY v DESC LIMIT 1",
  params: [id],
});

/** The fact that counts for this row: it is archived and still at the version the closing made. */
export async function closedOf(
  ctx: TopicsContext,
  row: Pick<AskDb, 'id' | 'kind' | 'state' | 'version'>,
): Promise<ClosedFact | undefined> {
  if (row.kind !== 'topic' || row.state !== 'archived') return undefined;
  const rows = await ctx.deps.store.rows<{ content_json: string }>(newestContent(row.id));
  const fact = closedFactOf(rows[0]?.content_json);
  return fact !== undefined && fact.v === row.version ? fact : undefined;
}

/** The sentence a ferret is refused with: who, when, why, and what is still possible. */
const closedSentence = (id: number | AskId, fact: ClosedFact): string => {
  const number = typeof id === 'number' ? id : Number(id.slice(1));
  // The owner's day is Pacific: after 4 PM in California the UTC day is already tomorrow.
  const date = new Date(fact.at).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
  return `${fact.name === 'the owner' ? 'The owner' : fact.name} closed #T${String(number)} on ${date}${
    fact.why === undefined ? '' : `: ${fact.why}`
  }. Nothing more on this. Something really new: a new topic.`;
};

/** The sentence for a topic the owner closed, or `undefined`: it is not closed by the owner (open, or archived by the machine). */
export async function closedSentenceOf(ctx: TopicsContext, topic: number): Promise<string | undefined> {
  const row = await ctx.deps.store.ask(topic);
  if (row === undefined) return undefined;
  const fact = await closedOf(ctx, row);
  return fact?.by === 'owner' ? closedSentence(topic, fact) : undefined;
}

/** Refuses a ferret's write onto a topic the owner closed (the owner's own new item is written without the topic and the topic stays shut: only the owner's press on "Open again" opens it). */
export async function refuseIfClosed(ctx: TopicsContext, by: string, topic: number): Promise<void> {
  if (isOwner(by)) return;
  const sentence = await closedSentenceOf(ctx, topic);
  if (sentence !== undefined) throw new AskRefusedError(sentence, 'invalid');
}

/** Closes an OPEN topic at the version read: archived, no look pending, the fact in the newest words row. */
const closeTopicStatements = (row: Pick<AskDb, 'id' | 'version'>, fact: ClosedFact): Statement[] => [
  {
    sql: `UPDATE asks SET state = 'archived', closed_at = ?, version = version + 1
          WHERE id = ? AND kind = 'topic' AND state = 'open' AND version = ?`,
    params: [fact.at, row.id, row.version],
    expectChanges: 1,
  },
  // A close does not owe a second look, and clears one an earlier archive left: an older build's look at the start would wake it.
  { sql: 'UPDATE ask_objects SET verify_pending = NULL WHERE ask_id = ?', params: [row.id] },
  {
    sql: `UPDATE ask_versions SET content_json = json_set(content_json, '$.closed', json(?))
          WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?)`,
    params: [JSON.stringify(fact), row.id, row.id],
    expectChanges: 1,
  },
];

/** Opens a topic the OWNER closed (the fact dies by the version: it needs no erasing). */
const openClosedStatement = (row: Pick<AskDb, 'id' | 'version'>, at: string): Statement => ({
  sql: `UPDATE asks SET state = 'open', closed_at = ?, version = version + 1
        WHERE id = ? AND kind = 'topic' AND state = 'archived' AND version = ?`,
  params: [at, row.id, row.version],
  expectChanges: 1,
});

/**
 * The ferret that leads the topic learns, at its next turn and as one quiet line, that the owner closed it: else it goes on working for a
 * topic nobody reads. The line is held (it wakes nobody), is the same sentence a write onto the closed topic is refused with, and a failure
 * to tell never undoes the close: it has happened and stays.
 */
async function tellLead(
  ctx: TopicsContext,
  row: Pick<AskDb, 'id' | 'from_ferret'>,
  text: string,
  sendId: string,
): Promise<void> {
  const lead = row.from_ferret;
  if (ctx.deps.tell === undefined || lead === null || lead === '' || isOwner(lead)) return;
  try {
    await ctx.deps.tell(lead, text, sendId);
  } catch {
    // A ferret that cannot be told learns it from the refusal of its next write: what the owner did is theirs and stays.
  }
}

/** What the lead reads when the owner opens a topic they closed: the earlier line (the close) is taken back, in order. */
const openedSentence = (id: number, at: string): string =>
  `The owner opened #T${String(id)} again on ${new Date(at).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })}: go on with it.`;

/** Closes the topic `ref` for the owner. An already closed or archived topic is left as it is. */
export async function closeTopic(
  ctx: TopicsContext,
  by: string,
  ref: AskRef,
  why: string | undefined,
): Promise<{ readonly closed: boolean }> {
  requireOwner(by, 'Closing a topic');
  const row = await ctx.deps.store.ask(numberOf(ref));
  if (row?.kind !== 'topic') throw new AskRefusedError(`${ref} is no topic`, 'not-found');
  if (row.state !== 'open') return { closed: false };
  const at = ctx.deps.clock.now();
  const fact: ClosedFact = {
    v: row.version + 1,
    by: 'owner',
    name: 'the owner',
    at,
    ...(why === undefined || why.trim() === '' ? {} : { why: why.trim() }),
  };
  const done = await ctx.deps.store.commit({
    request: {
      caller: 'asks',
      requestId: `close-topic:${ref}:v${row.version}`,
      digest: digestOf('close-topic', ref),
      result: '{}',
    },
    statements: closeTopicStatements(row, fact),
    changes: [mark(row.id)],
  });
  if (!done.ok && done.error.kind === 'stale')
    throw new AskRefusedError(`${ref} changed while it was closed: read it again`, 'stale');
  if (!unwrap(done).replayed) {
    ctx.deps.publish.changed({ ask: idText(row.id) });
    await tellLead(ctx, row, closedSentence(row.id, fact), `topic-closed:${String(row.id)}:${fact.at}`);
  }
  return { closed: true };
}

/** Opens a topic the owner closed again, whole. A topic that is not closed by the owner is left as it is. */
export async function openTopic(ctx: TopicsContext, by: string, ref: AskRef): Promise<{ readonly opened: boolean }> {
  requireOwner(by, 'Opening a closed topic');
  const row = await ctx.deps.store.ask(numberOf(ref));
  if (row?.kind !== 'topic') throw new AskRefusedError(`${ref} is no topic`, 'not-found');
  // Any archived topic: the owner may open one its ferret or the machine put away as well as one they closed (the button on the foot never refuses).
  if (row.state !== 'archived') return { opened: false };
  const was = await closedOf(ctx, row);
  const at = ctx.deps.clock.now();
  const done = await ctx.deps.store.commit({
    request: {
      caller: 'asks',
      requestId: `open-topic:${ref}:v${row.version}`,
      digest: digestOf('open-topic', ref),
      result: '{}',
    },
    statements: [openClosedStatement(row, at)],
    changes: [mark(row.id)],
  });
  if (!done.ok && done.error.kind === 'stale')
    throw new AskRefusedError(`${ref} changed while it was opened: read it again`, 'stale');
  if (!unwrap(done).replayed) {
    ctx.deps.publish.changed({ ask: idText(row.id) });
    // The lead was told of the close only when the owner closed it: then it is told, in order, that the work goes on. A topic the machine put away was never announced.
    if (was?.by === 'owner')
      await tellLead(ctx, row, openedSentence(row.id, at), `topic-opened:${String(row.id)}:${at}`);
  }
  return { opened: true };
}

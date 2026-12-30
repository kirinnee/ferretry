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
  AskForbiddenError,
  isOwner,
} from '../../../contract/v2/index.ts';
import { unwrap } from '../store/ports.ts';
import { type AskDb, idText } from '../store/rows.ts';
import type { Plan } from '../store/queries.ts';
import type { Statement } from '@ferretry/kernel/worker-db';
import { mark, numberOf } from './service-parts.ts';
import type { TopicsContext } from './context.ts';
import { howItStands, noOthersQuestionGuard, refuseIfOthersQuestion, standing } from './other-questions.ts';
import { tellWhileStopped } from './tidied-while-stopped.ts';
import { tidyFact, writeTidy } from './tidy.ts';

/** The fact. `by` is who closed it (the owner, or a lead ferret, named by `ferret`); `name` is how the sentences say so. */
export interface ClosedFact {
  /** The asks.version the closing made. */
  readonly v: number;
  readonly by: 'owner' | 'ferret';
  readonly name: string;
  /** The ferret that closed it (`by: 'ferret'`): the line for the owner finds it, and an Undo is its inverse. */
  readonly ferret?: string;
  /** A ferret DELETED it: it is shut like a topic the owner closed (nothing wakes it), and only the owner or its lead brings it back. */
  readonly deleted?: true;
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
    ...(typeof found.ferret === 'string' && found.ferret !== '' ? { ferret: found.ferret } : {}),
    ...(found.deleted === true ? { deleted: true as const } : {}),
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
  const who = fact.name === 'the owner' ? 'The owner' : fact.name;
  const why = fact.why === undefined ? '' : `: ${fact.why}`;
  if (fact.deleted === true)
    return `${who} deleted #T${String(number)} on ${date}${why}. It takes nothing more: its lead or the owner brings it back. Something really new: a new topic.`;
  return `${who} closed #T${String(number)} on ${date}${why}. Nothing more on this. Something really new: a new topic.`;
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

/** The statement that writes the `closed` fact into the newest words row: what keeps a topic shut (the wake guard reads it). */
export const closedFactStatement = (ask: number, fact: ClosedFact): Statement => ({
  sql: `UPDATE ask_versions SET content_json = json_set(content_json, '$.closed', json(?))
        WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?)`,
  params: [JSON.stringify(fact), ask, ask],
  expectChanges: 1,
});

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
  by?: string,
): Promise<void> {
  const lead = row.from_ferret;
  if (ctx.deps.tell === undefined || lead === null || lead === '' || isOwner(lead)) return;
  // A lead that was stopped hears ONE line for all that other ferrets did meanwhile, not one for each (`tidied-while-stopped.ts`).
  if (await tellWhileStopped(ctx, lead, by)) return;
  try {
    await ctx.deps.tell(lead, text, sendId);
  } catch {
    // A ferret that cannot be told learns it from the refusal of its next write: what the owner did is theirs and stays.
  }
}

/** The topic a write is about to open again, when a FERRET had closed it: its lead does not know why it is back (`undefined`: any other). */
export async function closedByFerret(ctx: TopicsContext, topic: number): Promise<AskDb | undefined> {
  const row = await ctx.deps.store.ask(topic);
  return row !== undefined && (await closedOf(ctx, row))?.by === 'ferret' ? row : undefined;
}

/** The lead of a topic it had closed learns that another ferret's new question opened it, and that nothing is asked of it. */
export async function tellReopened(ctx: TopicsContext, by: string, topic: AskDb, item: AskId): Promise<void> {
  if (isOwner(by) || topic.from_ferret === by) return;
  const who = (await ctx.deps.nameOf?.(by)) ?? 'another ferret';
  await tellLead(
    ctx,
    topic,
    `#T${String(topic.id)}, which was closed, is open again: ${who} has a new question on it (^${item}). There is nothing for you to do; close it again when that is answered.`,
    `topic-reopened:${idText(topic.id)}:v${String(topic.version)}`,
  );
}

/** What the lead reads when the owner opens a topic they closed: the earlier line (the close) is taken back, in order. */
const openedSentence = (id: number, at: string): string =>
  `The owner opened #T${String(id)} again on ${new Date(at).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })}: go on with it.`;

/** The project id of everything outside a git repository (the one board Unfiled): never "the same project". */
const UNFILED = 'unfiled';

/**
 * A thing of a lead that is GONE (`standing`: ended for good, or stopped for 72 hours): any lead of the SAME project may close and join it, else
 * nobody but the owner ever could, for an open topic keeps its ferret out of the archive. DELETING it asks more: a lead that ended for good, for
 * a stopped one can be started again. A living ferret above it is asked first; a living lead is written to, a stopped one never (a letter does
 * not start it). Throws the sentence that says whom to ask, returns when `by` may.
 */
export async function mayTidyGone(
  ctx: TopicsContext,
  by: string,
  lead: string,
  ref: string,
  deleting = false,
): Promise<void> {
  const whom = (await ctx.deps.nameOf?.(lead)) ?? 'the ferret that leads it';
  const stands = await standing(ctx, lead);
  if (stands.state === 'living') throw new AskForbiddenError(`${ref} belongs to another lead: write to ${whom}`);
  const how = howItStands(stands);
  if (stands.above !== undefined) {
    const who = (await ctx.deps.nameOf?.(stands.above)) ?? 'the lead above it';
    throw new AskForbiddenError(`${ref} was led by ${whom}, who ${how}: ask ${who}, who is above it`);
  }
  if (deleting && stands.state !== 'ended')
    throw new AskForbiddenError(
      `${ref} was led by ${whom}, who is stopped and can be started again: only the owner deletes it`,
    );
  if (!stands.free)
    throw new AskForbiddenError(
      `${ref} was led by ${whom}, who ${how}: ask the owner. Once it and the ferrets above it are stopped for 72 hours, a lead of its project may close or join it`,
    );
  const [theirs, mine] = [await ctx.deps.ferretFacts?.(lead), await ctx.deps.ferretFacts?.(by)];
  // Work outside any repository all sits on ONE shared board (Unfiled): that is no project two leads have in common.
  if (theirs?.project === undefined || theirs.project === UNFILED)
    throw new AskForbiddenError(
      `${ref} belongs to ${whom}, who ${how}, outside any project this machine knows of: ask the owner or the lead above it`,
    );
  if (mine?.project !== theirs.project)
    throw new AskForbiddenError(`${ref} belongs to ${whom}, who ${how}, in another project: ask the owner`);
}

/** What `mayTidy` is told when a topic is to be deleted. */
export const DELETING = 'Deleting a topic';

/**
 * WHO MAY CLOSE OR OPEN A TOPIC BY ITSELF (the owner, 2026-12-29: "allow them to close topics"): the owner always; a LEAD ferret for its own
 * topics and those of the ferrets below it (the one lineage, `isLeadOf`). Never a helper (it asks its lead), never another lead's topic (the
 * sentence says whom to write to), never a topic nobody leads, never the project's standing topic (the next plan question is asked on it). A
 * ferret always says why. Answers the ferret that acts, or `undefined` for the owner.
 */
export async function mayTidy(
  ctx: TopicsContext,
  by: string,
  row: Pick<AskDb, 'id' | 'from_ferret' | 'raise_key'>,
  what: string,
  why: string | undefined,
  needsWhy = true,
): Promise<string | undefined> {
  if (isOwner(by)) return undefined;
  const ref = `#T${String(row.id)}`;
  if ((await ctx.deps.isHelper?.(by)) === true)
    throw new AskForbiddenError(`${what} is for a lead: ask your lead to do it`);
  const lead = row.from_ferret;
  if (lead === null || lead === '' || isOwner(lead))
    throw new AskForbiddenError(`${ref} is the owner's, not a ferret's: ask the owner`);
  if (lead !== by && (await ctx.deps.isLeadOf?.(by, lead)) !== true)
    await mayTidyGone(ctx, by, lead, ref, what === DELETING);
  if (row.raise_key?.startsWith('standing:') === true)
    throw new AskForbiddenError(
      `${ref} is the project's standing topic, which plans are asked on: only the owner may do this`,
    );
  if (needsWhy && (why === undefined || why.trim() === ''))
    throw new AskRefusedError(`say why: ${what.toLowerCase()} takes --why`, 'invalid');
  return by;
}

/** Closes the topic `ref` for the owner, or for the lead ferret that may (`mayTidy`). An already closed or archived topic is left as it is. */
export async function closeTopic(
  ctx: TopicsContext,
  by: string,
  ref: AskRef,
  why: string | undefined,
): Promise<{ readonly closed: boolean }> {
  const row = await ctx.deps.store.ask(numberOf(ref));
  if (row?.kind !== 'topic') throw new AskRefusedError(`${ref} is no topic`, 'not-found');
  const ferret = await mayTidy(ctx, by, row, 'Closing a topic', why);
  if (row.state !== 'open') return { closed: false };
  // Another ferret's open question is not ours to put away: read now for the sentence, and again INSIDE the commit (the guard below).
  const mine =
    ferret === undefined ? undefined : await refuseIfOthersQuestion(ctx, row.id, ferret, row.from_ferret ?? undefined);
  const at = ctx.deps.clock.now();
  const fact: ClosedFact = {
    v: row.version + 1,
    ...(ferret === undefined
      ? { by: 'owner' as const, name: 'the owner' }
      : { by: 'ferret' as const, name: (await ctx.deps.nameOf?.(ferret)) ?? 'a ferret', ferret }),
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
    // A ferret's close leaves its line for the owner (who, why, Undo) in the SAME commit; the owner's own close leaves none.
    statements: [
      ...(mine === undefined ? [] : [noOthersQuestionGuard(row.id, mine)]),
      ...closeTopicStatements(row, fact),
      ...(ferret === undefined
        ? []
        : [
            writeTidy(
              row.id,
              tidyFact({
                kind: 'closed',
                what: 'topic',
                by: ferret,
                byName: fact.name,
                ...(fact.why === undefined ? {} : { why: fact.why }),
                at,
                v: fact.v,
              }),
            ),
          ]),
    ],
    changes: [mark(row.id)],
  });
  if (!done.ok && done.error.kind === 'stale') {
    // A question of another ferret that came in the same moment: say so by name rather than "read it again".
    if (ferret !== undefined) await refuseIfOthersQuestion(ctx, row.id, ferret, row.from_ferret ?? undefined);
    throw new AskRefusedError(`${ref} changed while it was closed: read it again`, 'stale');
  }
  if (!unwrap(done).replayed) {
    ctx.deps.publish.changed({ ask: idText(row.id) });
    // The lead is told, unless it is the one that closed it.
    if (ferret === undefined || ferret !== row.from_ferret)
      await tellLead(ctx, row, closedSentence(row.id, fact), `topic-closed:${String(row.id)}:${fact.at}`, ferret);
  }
  return { closed: true };
}

/** Opens a topic the owner closed again, whole. A topic that is not closed by the owner is left as it is. */
export async function openTopic(ctx: TopicsContext, by: string, ref: AskRef): Promise<{ readonly opened: boolean }> {
  const row = await ctx.deps.store.ask(numberOf(ref));
  if (row?.kind !== 'topic') throw new AskRefusedError(`${ref} is no topic`, 'not-found');
  const ferret = await mayTidy(ctx, by, row, 'Opening a closed topic', undefined, false);
  // What the owner closed himself, only he opens (the owner's word stands over a ferret's).
  if (ferret !== undefined && row.state === 'archived') {
    const shut = await closedOf(ctx, row);
    // What the owner did himself (a close, or a delete of his own), only he takes back; what a ferret deleted, its lead or the owner brings back.
    if (shut?.by === 'owner' && !(shut.deleted === true && shut.ferret !== undefined))
      throw new AskForbiddenError(`${ref} was closed or deleted by the owner: only the owner opens it`);
  }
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
    // Opening moves the version, which ends the fact of a ferret's close or delete by itself: nothing to erase.
    statements: [openClosedStatement(row, at)],
    changes: [mark(row.id)],
  });
  if (!done.ok && done.error.kind === 'stale')
    throw new AskRefusedError(`${ref} changed while it was opened: read it again`, 'stale');
  if (!unwrap(done).replayed) {
    ctx.deps.publish.changed({ ask: idText(row.id) });
    // The lead was told of the close only when the owner closed it: then it is told, in order, that the work goes on. A topic the machine put away was never announced.
    if (was?.by === 'owner' && was.deleted !== true)
      await tellLead(ctx, row, openedSentence(row.id, at), `topic-opened:${String(row.id)}:${at}`);
  }
  return { opened: true };
}

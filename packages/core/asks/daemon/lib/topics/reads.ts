import {
  type AgendaRead,
  type AgendaRound,
  type AgendaPreviousRead,
  type AgendaSummary,
  type AskId,
  type ClosedCursor,
  closedCursorOf,
  parseClosedCursor,
  type AskRef,
  type TopicPreviousRead,
  type TopicRead,
  ANSWER_IN_APP,
  answeredInChat,
  AskForbiddenError,
  isRightQuestionRow,
  etagOf,
  HUNG_ACTS_READ,
  readOfRequest,
  requestMark,
  StoredRequestSchema,
} from '../../../contract/v2/index.ts';
import { readDocument } from '../document.ts';
import { withoutDeleted } from './deleting.ts';
import { actsRead, shownRead, withActTabs } from '../hung/reads.ts';
import { type HeldDb, planHeld, planInner, planItemOf, planShown, type ShownDb } from '../hung/statements.ts';
import { planChatOf } from '../chats/statements.ts';
import { planItemFacts } from '../../find/plans.ts';
import { type ReplyFacts, replyOf } from '../replies.ts';
import { planAskRow } from '../store/queries.ts';
import { type AskDb, idText, waitingOf } from '../store/rows.ts';
import {
  existingAgenda,
  existingSummary,
  existingTopic,
  existingTopicRead,
  isExisting,
  storedTopic,
  topicAndGoal,
} from './existing.ts';
import { endOf, joinFactOf } from './joining.ts';
import { joinsOfRead } from './joining-items.ts';
import { planGiven } from './orphans.ts';
import { planPreviousBody, planPreviousStamp, previousAgenda, previousOf, previousTopic } from './previous.ts';
import { type ObjectDb, type AgendasBefore, planAgendasOf, planObject, projectionOf } from './statements.ts';
import {
  AGENDAS_LISTED,
  CLOSED_LISTED,
  type SummaryRow,
  later,
  listPlans,
  noDocument,
  numberOf,
  closedAsOf,
  type StoredAgenda,
} from './service-parts.ts';
import type { TopicsContext } from './context.ts';
import { maskedTexts } from './neighbours.ts';
import { roundsWithReply } from './rounds-with-reply.ts';
import { planSaidCounts, type SaidCount, talkCount } from './talk.ts';

/**
 * A topic: its words and tabs, and its agendas (the open ones on top, newest first, then the latest closed ones; `moreClosed` says
 * when the closed ones go on). An old item reads as a topic too, its own pending ask the first of its agendas.
 */
export async function readTopic(
  ctx: TopicsContext,
  ref: AskRef,
  options: { readonly existing: boolean },
): Promise<TopicRead | undefined> {
  const snapshot = await snapshotOf(ctx, numberOf(ref), true);
  if (snapshot === undefined) return undefined;
  const { object } = snapshot;
  if (snapshot.row.kind === 'agenda') return undefined;
  if (snapshot.row.kind !== 'topic') {
    if (!options.existing) return undefined;
    // An old item is read as its one document: its row and its tabs from ONE transaction (the snapshot's row is only the kind).
    // (An ask is never deleted: the one the snapshot found is there.)
    // The agendas it lists come from that same transaction: an agenda answered meanwhile is listed once, in one state.
    const found = (await readDocument(ctx.deps.store, snapshot.row.id, [
      ...listPlans(snapshot.row.id),
      planObject(snapshot.row.id),
    ])) as NonNullable<Awaited<ReturnType<typeof readDocument>>>;
    const listed = await listedAgendas(ctx, found.row, found.extra, found.row.closed_at ?? found.row.raised_at);
    return {
      ...existingTopicRead(
        found.row,
        existingTopic(found.row, found.read.document, projectionOf(found.extra[2]?.[0] as ObjectDb | undefined)),
        listed.agendas,
        listed.updatedAt,
      ),
      ...(listed.moreClosed === undefined ? {} : { moreClosed: listed.moreClosed }),
    };
  }
  const { row } = snapshot;
  const listed = await listedAgendas(
    ctx,
    row,
    snapshot.listing as readonly (readonly unknown[])[],
    (object as ObjectDb).updated_at,
  );
  // A topic joined into another leads to the END of the chain; its own words stay as they were.
  const end = (await joinFactOf(ctx, row)) === undefined ? undefined : await endOf(ctx, row.id);
  return {
    id: idText(row.id),
    etag: etagOf(idText(row.id), row.version),
    ...snapshot.previous,
    state: row.state === 'archived' ? 'archived' : 'open',
    ...(end === undefined || end === row.id ? {} : { joinedInto: idText(end) }),
    ...(row.from_ferret === null ? {} : { lead: row.from_ferret }),
    ...topicAndGoal(storedTopic(row, (object as ObjectDb).body_json)),
    agendas: listed.agendas,
    updatedAt: listed.updatedAt,
    ...(listed.moreClosed === undefined ? {} : { moreClosed: listed.moreClosed }),
  };
}

/** The topic as its last whole write found it (`undefined`: written once, or no such topic). */
export async function previousTopicRead(ctx: TopicsContext, ref: AskRef): Promise<TopicPreviousRead | undefined> {
  const id = numberOf(ref);
  const [rows, previous] = await ctx.deps.store.together([planAskRow(id), planPreviousBody(id)]);
  const row = (rows as readonly AskDb[])[0];
  return row?.kind === 'topic' ? previousTopic(row, previous as readonly unknown[]) : undefined;
}

/** The agenda as its last whole write found it (`undefined`: written once, or no such agenda). */
export async function previousAgendaRead(ctx: TopicsContext, ref: AskRef): Promise<AgendaPreviousRead | undefined> {
  const id = numberOf(ref);
  const [rows, previous, objects] = await ctx.deps.store.together([
    planAskRow(id),
    planPreviousBody(id),
    planObject(id),
  ]);
  const row = (rows as readonly AskDb[])[0];
  const object = (objects as readonly ObjectDb[])[0];
  return row?.kind === 'agenda' && object?.topic_id != null
    ? previousAgenda(row, object.topic_id, previous as readonly unknown[])
    : undefined;
}

/** A Request, whoever made it: it says so itself, or the owner's Requests know it by its raiser and key (a held setting). */
const isRequest = (row: AskDb, object: ObjectDb): boolean =>
  object.request_json !== null ||
  requestMark({ type: 'agenda', raisedBy: row.raised_by, raiser: row.raiser, raiseKey: row.raise_key }) !== undefined;

/** Whether it is with its ferret after a reply of theirs. */
const replyOn = async (ctx: TopicsContext, row: AskDb): Promise<Pick<AgendaRead, 'reply'>> =>
  replyOf({
    ...row,
    ...(await ctx.deps.store.one<ReplyFacts>(planItemFacts(row.id))),
    chat: (await ctx.deps.store.one<{ ferret: string | null }>(planChatOf(row.id)))?.ferret ?? null,
  });

/**
 * An agenda: its words, thread and links, and the current action. An old ask reads as an agenda too (its own topic).
 *
 * `inChat`: the read of an app that reaches this computer over the MCP server. It hears whether the item may be answered there. A
 * Request is not read there at all: nothing of what stands in it goes out.
 */
export async function readAgenda(
  ctx: TopicsContext,
  ref: AskRef,
  options: { readonly existing: boolean; readonly inChat?: boolean },
): Promise<AgendaRead | undefined> {
  const snapshot = await snapshotOf(ctx, numberOf(ref));
  if (snapshot === undefined) return undefined;
  const { row } = snapshot;
  if (row.kind !== 'agenda')
    return options.existing && row.kind !== 'topic'
      ? { ...existingAgenda(row, ctx.deps.clock.now()), ...(await replyOn(ctx, row)) }
      : undefined;
  const object = snapshot.object as ObjectDb;
  if (options.inChat === true && isRequest(row, object)) {
    // The program's own is listed nowhere there, so it reads as an id that is not there; but the merge, push, GitHub-command and tool questions
    // are listed (they were before they were Requests) and say they are answered in the app.
    if (row.raised_by !== 'agent' && !isRightQuestionRow({ raiser: row.raiser ?? undefined, raiseKey: row.raise_key }))
      return undefined;
    throw new AskForbiddenError(ANSWER_IN_APP);
  }
  const stored = JSON.parse(object.body_json) as StoredAgenda;
  const closedAs = closedAsOf(row);
  const rounds = roundsWithReply(row, stored);
  const talk = talkCount((await ctx.deps.store.rows<SaidCount>(planSaidCounts(row.id))) ?? [], rounds);
  const given = await ctx.deps.store.one<{ text: string }>(planGiven(row.id));
  const topic = idText(object.topic_id as number);
  // Never for a Request: what a command, a merge or a sign-in allows is the press alone.
  const wordsWith =
    row.state === 'open' && row.raise_key !== null && !isRequest(row, object)
      ? (ctx.deps.asks.wordsWith?.(row.raiser, row.raise_key) ?? [])
      : [];
  return {
    id: idText(row.id),
    etag: etagOf(idText(row.id), row.version),
    ...snapshot.previous,
    state: row.state,
    waiting: waitingOf(row, ctx.deps.clock.now()),
    ...(await replyOn(ctx, row)),
    // A reply to the current round is being applied by its raiser: the agenda takes no whole write until it is recorded.
    ...(object.answering === null ? {} : { answering: true as const }),
    ...(row.from_ferret === null ? {} : { lead: row.from_ferret }),
    ...(given === undefined ? {} : { given: given.text }),
    ...(await joinsOfRead(ctx, row)),
    topic,
    agenda: {
      title: row.title,
      topic,
      premise: row.why,
      context: row.context ?? '',
      whereWeAre: stored.whereWeAre,
      rounds,
      links: stored.links,
    },
    // Beside `agenda`, never inside it: a reader that knows no page drops the neighbour, and the plain `agenda` above is all it reads.
    ...(stored.page === undefined ? {} : { page: withActTabs(stored.page, snapshot.acts.hung ?? []) }),
    action: (rounds.at(-1) as AgendaRound).action,
    ...(talk === 0 ? {} : { talk }),
    ...(wordsWith.length === 0 ? {} : { wordsWith }),
    ...(object.request_json === null
      ? {}
      : { request: readOfRequest(StoredRequestSchema.parse(JSON.parse(object.request_json))) }),
    ...(closedAs === undefined ? {} : { closedAs }),
    ...snapshot.acts,
    // Over the MCP server nothing of a Request goes out, not even that one is shown here.
    ...(options.inChat === true ? {} : snapshot.shown),
    ...(options.inChat === true
      ? {
          answeredInChat: answeredInChat({
            raisedBy: row.raised_by,
            raiser: row.raiser,
            raiseKey: row.raise_key,
            acts:
              (snapshot.acts.hung?.filter(act => act.state !== 'ended').length ?? 0) +
              (snapshot.shown.requests?.filter(each => each.state === 'open').length ?? 0),
          }),
        }
      : {}),
  };
}

/**
 * One page of the agendas on a topic, newest first: summary rows only (never a document). `state` is one state, `open`, or
 * `closed` (every state but open); `before` goes on from the last row of the page before (`next` is it, when there is more): its id,
 * or for `closed` its place in the order the rows end in (see {@link ClosedCursor}). An old item's own pending ask is the first row of
 * its open ones.
 */
export async function agendasOf(
  ctx: TopicsContext,
  topic: number,
  state: string | undefined,
  page: { readonly limit?: number; readonly before?: AgendasBefore } = {},
): Promise<{ readonly agendas: readonly AgendaSummary[]; readonly next?: AskId | ClosedCursor }> {
  const limit = Math.min(page.limit ?? AGENDAS_LISTED, AGENDAS_LISTED);
  const withOwn = page.before === undefined;
  // The page and (for the first page of an old item) the item itself are one read: one moment.
  const [rows, ownRows] = await ctx.deps.store.together([
    planAgendasOf(topic, state, limit + 1, page.before),
    ...(withOwn ? [planAskRow(topic)] : []),
  ]);
  const own = (ownRows?.[0] as AskDb | undefined) ?? undefined;
  // An old item's own ask is a row of this list only when its state is the one asked for (`closed` is every state but open).
  const asked =
    own !== undefined && (state === undefined || (state === 'closed' ? own.state !== 'open' : own.state === state));
  return await agendaPage(ctx, rows as readonly SummaryRow[], limit, asked ? own : undefined, state === 'closed');
}

/**
 * One page of summaries from its rows (one more than `limit` says there is a next); an old item's own pending ask leads the open ones.
 * This is the ONE place a topic's items get their titles from (the topic, its item list, the ferret's own page), so every saved secret is masked
 * here, in the title as it was written: a topic holds items of several ferrets, and any ferret may read it.
 * The next of a `closed` page is the PLACE of its last row in the closed order (when it ended, then its id), any other page's its id.
 */
async function agendaPage(
  ctx: TopicsContext,
  rows: readonly SummaryRow[],
  limit: number,
  old: AskDb | undefined,
  closed: boolean,
): Promise<{ readonly agendas: readonly AgendaSummary[]; readonly next?: AskId | ClosedCursor }> {
  const now = ctx.deps.clock.now();
  const agendas = rows.slice(0, limit).map(
    (row): AgendaSummary => ({
      id: idText(row.id),
      title: row.title,
      state: row.state,
      waiting: waitingOf(
        { state: row.state as never, waiting: row.waiting as never, snoozed_until: row.snoozed_until },
        now,
      ),
      action: row.action,
      urgency: row.urgency,
      at: row.raised_at,
      ...(row.closed_at === null ? {} : { closedAt: row.closed_at }),
      ...(row.close_reason === null ? {} : { closeReason: row.close_reason }),
      ...(row.theirs === null ? {} : { from: row.theirs }),
      ...(row.whose === null ? {} : { whose: row.whose }),
    }),
  );
  const own = old !== undefined && isExisting(old) ? [existingSummary(old, now)] : [];
  const last = agendas.at(-1);
  const listed = [...own, ...agendas];
  const titles = await maskedTexts(
    ctx,
    listed.map(each => each.title),
  );
  return {
    agendas: listed.map((each, at) => ({ ...each, title: titles[at] ?? '' })),
    ...(rows.length > limit && last !== undefined
      ? { next: closed ? closedCursorOf(last.closedAt ?? last.at, last.id) : last.id }
      : {}),
  };
}

/** The agendas of one topic, by its id. */
export async function agendas(
  ctx: TopicsContext,
  topic: AskRef,
  state: string | undefined,
  page: { readonly limit?: number; readonly before?: AskRef | ClosedCursor } = {},
): Promise<{ readonly agendas: readonly AgendaSummary[]; readonly next?: AskId | ClosedCursor }> {
  return await agendasOf(ctx, numberOf(topic), state, {
    ...(page.limit === undefined ? {} : { limit: page.limit }),
    ...(page.before === undefined
      ? {}
      : { before: state === 'closed' ? parseClosedCursor(page.before as ClosedCursor) : numberOf(page.before) }),
  });
}

/**
 * What a topic read lists, from the rows of its own read transaction (`listPlans`): the open agendas first (an old item's own
 * pending ask among them), then the latest closed ones. Each agenda is in one of the two pages, never both.
 */
async function listedAgendas(
  ctx: TopicsContext,
  row: AskDb,
  read: readonly (readonly unknown[])[],
  touched: string,
): Promise<{
  readonly agendas: readonly AgendaSummary[];
  readonly moreClosed?: ClosedCursor;
  readonly updatedAt: string;
}> {
  const open = await agendaPage(
    ctx,
    read[0] as readonly SummaryRow[],
    AGENDAS_LISTED,
    row.state === 'open' ? row : undefined,
    false,
  );
  const closed = await agendaPage(ctx, read[1] as readonly SummaryRow[], CLOSED_LISTED, undefined, true);
  const rows = [...(read[0] as readonly SummaryRow[]), ...(read[1] as readonly SummaryRow[])];
  return {
    agendas: [...open.agendas, ...closed.agendas],
    updatedAt: rows.reduce((newest, each) => later(newest, later(each.changed_at, each.closed_at ?? '')), touched),
    ...(closed.next === undefined ? {} : { moreClosed: closed.next as ClosedCursor }),
  };
}

/** The topics, as Find rows (one page): the same summary rows every ask list is. One an older build made beside a Request is no topic of his. */
export async function topics(
  ctx: TopicsContext,
  caller: string,
  query: { readonly state?: ('open' | 'archived')[]; readonly limit?: number; readonly cursor?: string },
) {
  const found = await ctx.deps.asks.find(caller, {
    type: ['topic'],
    requests: 'none',
    state: query.state ?? ['open'],
    ...(query.limit === undefined ? {} : { limit: query.limit }),
    ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
  });
  // A topic a ferret or the owner deleted is out of every list at once (it stays readable by its number, for its Undo).
  return await withoutDeleted(ctx, found);
}

/**
 * An ask's row and its document as of ONE moment: a write that lands between the two reads moves the row's version (an answer, a
 * rewrite and an archive all do), so the row is read again after the document and the pair is used only when its version and state
 * are still what they were. A pair a writer split is read again; one that keeps moving is refused `busy`, never combined.
 * `object` is undefined for an ask that is neither of the two objects (an old item).
 */
async function snapshotOf(
  ctx: TopicsContext,
  id: number,
  listing = false,
): Promise<
  | {
      readonly row: AskDb;
      readonly object: ObjectDb | undefined;
      /** What the row says of the version it replaced ({@link previousOf}). */
      readonly previous: ReturnType<typeof previousOf>;
      readonly acts: ReturnType<typeof actsRead>;
      readonly shown: ReturnType<typeof shownRead>;
      readonly listing: readonly (readonly unknown[])[] | undefined;
    }
  | undefined
> {
  // The row, its document and (a topic read) the pages of its agendas are ONE read transaction on the worker: one moment.
  const [rows, objects, stamps, held, on, inner, shown, ...pages] = (await ctx.deps.store.together([
    planAskRow(id),
    planObject(id),
    planPreviousStamp(id),
    planHeld(id, HUNG_ACTS_READ + 1),
    planItemOf(id),
    planInner(id),
    planShown(id),
    ...(listing ? listPlans(id) : []),
  ])) as [
    readonly AskDb[],
    readonly ObjectDb[],
    readonly unknown[],
    readonly HeldDb[],
    readonly { id: number }[],
    readonly unknown[],
    readonly ShownDb[],
    ...(readonly unknown[])[],
  ];
  const row = rows[0];
  if (row === undefined) return undefined;
  const object = objects[0];
  if ((row.kind === 'topic' || row.kind === 'agenda') && object === undefined) throw noDocument(id);
  return {
    row,
    object,
    previous: previousOf(idText(id), stamps),
    acts: { ...actsRead(held, on), ...(inner.length > 0 ? { onItemOnly: true as const } : {}) },
    shown: shownRead(shown),
    listing: listing ? pages : undefined,
  };
}

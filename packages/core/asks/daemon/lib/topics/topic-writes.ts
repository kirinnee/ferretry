import { refuseIfClosed } from './closing.ts';
import {
  type AskId,
  AskRefusedError,
  type AskRef,
  type RequestMeta,
  RequestMetaSchema,
  requireTopicPreferences,
  type TopicCreate,
  TopicCreateSchema,
  type TopicReplace,
  TopicReplaceSchema,
  actorOf,
  checkRaiseAuthority,
  digestOf,
  isOwner,
  requireOwnerOrRaiser,
  topicReference,
  closedWithOthers,
  etagOf,
  requestAnswerId,
} from '../../../contract/v2/index.ts';
import { type NearCandidate, likeOpen, oneLine, openTwin } from '../near.ts';
import { idText } from '../store/rows.ts';
import { MAX_OPEN_PER_FERRET } from '../store/statements.ts';
import { projectionOfTopic, isExisting, keepingGoal } from './existing.ts';
import { type ObjectWrite, projectionOf } from './statements.ts';
import { numberOf, whoOf } from './service-parts.ts';
import { fitsOrRefuse, objectOf, createdOf, replacedOf, replacedExistingOf } from './write-parts.ts';
import type { TopicsContext } from './context.ts';

export async function createTopic(
  ctx: TopicsContext,
  caller: string,
  input: TopicCreate,
  meta: RequestMeta,
  raiseKey?: string,
  /** A ferret's own topic is compared with its own open ones: on for a ferret (never the owner, never a plugin's raise key) unless a rig says false. */
  options: { readonly near?: boolean } = {},
): Promise<{ readonly id: AskId; readonly etag: string; readonly hint?: string; readonly existing?: true }> {
  const parsed = TopicCreateSchema.parse(input);
  const { requestId } = RequestMetaSchema.parse(meta);
  const by = actorOf(caller, meta.by, 'raise');
  const who = whoOf(by, caller);
  checkRaiseAuthority(who, by, caller);
  requireTopicPreferences(by, parsed.topic);
  const write: ObjectWrite = {
    kind: 'topic',
    title: parsed.topic.title,
    premise: parsed.topic.premise,
    context: parsed.topic.context,
    document: { ...projectionOfTopic(parsed.topic), tabs: parsed.topic.tabs },
    topicId: null,
    urgency: parsed.urgency,
  };
  fitsOrRefuse(ctx, write);
  const near = (options.near ?? true) && who.raisedBy === 'agent' && !isOwner(by) && raiseKey === undefined;
  const make = async () =>
    await createdOf(ctx, by, requestId, digestOf('topic.create', parsed), write, who, { raiseKey });
  if (!near || parsed.newItem !== undefined) return await make();
  // One at a time per ferret: two equal ones at once make one topic, not two.
  return await ctx.creates.run(`ferret:${by}`, async () => {
    const asked = { title: write.title, ask: write.premise };
    const others = (await ctx.deps.store.seen(by, requestId)) === undefined ? await nearTopics(ctx, by) : [];
    const same = openTwin(asked, others);
    const row = same === undefined ? undefined : await ctx.deps.store.ask(numberOf(same.id as AskId));
    if (row !== undefined) {
      const id = idText(row.id);
      const named = topicReference(id);
      return {
        id,
        existing: true as const,
        etag: etagOf(id, row.version),
        hint: `${named} has this very name and first line and is open, so no second one was made and nothing of this file was written. What is new goes on it: fy topic show ${id} --yaml > f; edit f; fy topic put ${id} --file f`,
      };
    }
    const like = likeOpen(asked, others);
    const made = await make();
    return like === undefined ? made : { ...made, hint: likeTopic(like) };
  });
}

/** The line under a new topic that looks like one the ferret has open. */
export const likeTopic = (like: NearCandidate): string =>
  `${topicReference(like.id as AskId)} «${oneLine(like.title)}» of yours looks like it. If they are one thing, put the items on one of them.`;

const TOPICS_READ = 'SELECT id, title, why, raiser FROM asks WHERE';
const OPEN_TOPICS = "kind = 'topic' AND state = 'open' AND raised_by = 'agent' AND raise_key IS NULL";
/** The open topics `by` raised, newest first (index `asks_raiser`): as many as it may have items, so one it has is found by its name again. */
export const OWN_TOPICS_SQL = `${TOPICS_READ} raiser = ? AND ${OPEN_TOPICS} ORDER BY id DESC LIMIT ${String(MAX_OPEN_PER_FERRET)}`;

/** An open topic as these reads give it. */
interface TopicRow {
  readonly id: number;
  readonly title: string;
  readonly why: string;
  readonly raiser: string;
}

/** What a near check compares a new topic of `by` with: its own open ones, newest first. An item and a topic belong to their ferret. */
export async function nearTopics(ctx: TopicsContext, by: string): Promise<readonly NearCandidate[]> {
  return (await ctx.deps.store.rows<TopicRow>({ sql: OWN_TOPICS_SQL, params: [by] })).map(row => ({
    id: idText(row.id),
    title: row.title,
    ask: row.why,
  }));
}

/** How long an answered question is still the one a new item may repeat: three days, a weekend with its evening before. */
const ANSWERED_FOR_MS = 72 * 60 * 60 * 1_000;
/** The most of those that are over one check reads, beside every open one: a double of an open one is found however many there are. */
const OVER_READ = 50;

/** Whether the owner put away this one question. Not when it went with all of a ferret they stopped, or with all of the agent ferrets, or when a lead did it: nobody judged it. */
const putAwayItself = (id: number, act: string | null | undefined): boolean => {
  if (typeof act !== 'string') return false;
  const { by, id: answer } = JSON.parse(act) as { readonly by: string; readonly id: string };
  return isOwner(by) && !Object.values(closedWithOthers).some(of => requestAnswerId(by, of(idText(id))) === answer);
};

/**
 * What a new agenda of `by` may repeat: its own open ones, on every topic and on none. Another ferret's is never compared, on the same topic neither: an
 * item belongs to its ferret, and two that ask the same are two questions. A plugin's or the machine's agenda is never compared. With the open ones come those the
 * owner answered in the last {@link ANSWERED_FOR_MS}: what came of an answer, and what is asked anew, go on that same item. So do those they put away as
 * not needed in that time: asked again, they would have to say no twice ({@link putAwayItself}). A Got it they pressed or put away is over, so it is not one of them.
 */
export async function nearOpen(ctx: TopicsContext, by: string): Promise<readonly NearCandidate[]> {
  type Row = {
    id: number;
    title: string;
    why: string;
    has_page: number | null;
    tells: number | null;
    answered: number;
    state?: string;
    /** The act that put it away: who, and the id it is kept by. */
    put_away?: string | null;
    answered_at?: string | null;
  };
  const since = new Date(Date.parse(ctx.deps.clock.now()) - ANSWERED_FOR_MS).toISOString();
  // The open ones come first, so what is over never takes the place of one that is open.
  const sql =
    "SELECT a.id, a.title, a.why, a.state, json_type(o.body_json, '$.page') IS NOT NULL AS has_page, coalesce(json_extract(o.body_json, '$.page.type'), o.action) = 'got-it' AS tells, (a.state <> 'open' OR a.waiting = 'ferret') AS answered, CASE WHEN a.state = 'dismissed' THEN (SELECT json_object('by', d.by, 'id', d.answer_id) FROM ask_acts d WHERE d.ask_id = a.id AND d.effect = 'dismiss' ORDER BY d.seq DESC LIMIT 1) END AS put_away, coalesce(a.closed_at, (SELECT max(d.at) FROM ask_acts d WHERE d.ask_id = a.id AND d.effect <> 'dismiss'), (SELECT max(m.at) FROM ask_messages m WHERE m.ask_id = a.id AND (m.who = 'host' OR m.who LIKE 'device:%'))) AS answered_at FROM asks a JOIN ask_objects o ON o.ask_id = a.id LEFT JOIN ask_requests r ON r.ask_id = a.id WHERE a.kind = 'agenda' AND a.raised_by = 'agent' AND a.raise_key IS NULL AND r.ask_id IS NULL AND (a.state = 'open' OR (o.action IS NOT 'got-it' AND a.closed_at >= ? AND ((a.state = 'answered' AND a.close_reason IS NULL) OR (a.state = 'dismissed' AND a.close_reason = 'dismissed')))) AND a.raiser = ? ORDER BY a.state = 'open' DESC, a.id DESC LIMIT ?";
  const rows = await ctx.deps.store.rows<Row>({ sql, params: [since, by, MAX_OPEN_PER_FERRET + OVER_READ] });
  return rows
    .filter(row => row.state !== 'dismissed' || putAwayItself(row.id, row.put_away))
    .map(row => ({
      id: idText(row.id),
      title: row.title,
      ask: row.why,
      ...(row.has_page === 1 ? { page: true } : {}),
      ...(row.tells === 1 ? { tells: true } : {}),
      ...(row.answered === 1 ? { answered: true } : {}),
      ...(row.state === 'dismissed' ? { putAway: true } : {}),
      ...(row.answered === 1 && row.answered_at ? { answeredAt: row.answered_at } : {}),
    }));
}

export async function replaceTopic(
  ctx: TopicsContext,
  caller: string,
  ref: AskRef,
  input: TopicReplace,
  meta: RequestMeta,
  options: { readonly ferret?: boolean } = {},
): Promise<{ readonly etag: string; readonly changed: boolean }> {
  const parsed = TopicReplaceSchema.parse(input);
  const { requestId } = RequestMetaSchema.parse(meta);
  const by = actorOf(caller, meta.by, 'patch');
  const row = await ctx.deps.store.ask(numberOf(ref));
  // An existing item is a topic under its own id (its words and tabs written whole through its own patch: no data moves).
  if (row !== undefined && isExisting(row)) {
    // A ferret rewrites an old item through its own put, which names what stayed as it was; the topic spelling is no way around that.
    if (options.ferret === true)
      throw new AskRefusedError(`${ref} is an agenda item: rewrite it with fy agenda put ${ref} --file f`, 'invalid');
    return await replacedExistingOf(ctx, caller, by, ref, parsed, meta);
  }
  return await replacedOf(
    ctx,
    by,
    requestId,
    digestOf('topic.replace', [ref, parsed]),
    ref,
    'topic',
    parsed.etag,
    async row => {
      requireOwnerOrRaiser(by, row.raiser);
      // A ferret's put on a topic the owner closed is refused; the owner's own write of the topic's words is theirs and goes through.
      await refuseIfClosed(ctx, by, row.id);
      const stored = projectionOf(await objectOf(ctx, row.id));
      requireTopicPreferences(by, parsed.topic, stored);
      const topic = keepingGoal(parsed.topic, stored);
      const write: ObjectWrite = {
        kind: 'topic',
        title: topic.title,
        premise: topic.premise,
        context: topic.context,
        document: { ...projectionOfTopic(topic), tabs: topic.tabs },
        topicId: null,
        urgency: row.urgency,
      };
      // An archived topic written again is back (nothing was deleted).
      return { write, reopen: row.state === 'archived', spoke: isOwner(by) };
    },
  );
}

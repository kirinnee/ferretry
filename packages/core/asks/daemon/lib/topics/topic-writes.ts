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
} from '../../../contract/v2/index.ts';
import { type Joins, type NearCandidate, type NearVerdict, nearItems, nearRefusal } from '../near.ts';
import { idText } from '../store/rows.ts';
import { projectionOfTopic, isExisting, keepingGoal } from './existing.ts';
import { type ObjectWrite, projectionOf } from './statements.ts';
import { numberOf, whoOf } from './service-parts.ts';
import { fitsOrRefuse, objectOf, createdOf, replacedOf, replacedExistingOf } from './write-parts.ts';
import type { TopicsContext } from './context.ts';
import { maskedTexts, newestOfNeighbours, ofNeighbours, OTHERS_READ } from './neighbours.ts';
import { howItStands, standing } from './other-questions.ts';
import { writtenParts } from './asked-parts.ts';
import { mayStand, takesQuestion } from './joining-items.ts';
import { standsWith } from './standing-items.ts';
import { TOLD_SQL } from '../../find/plans.ts';

export async function createTopic(
  ctx: TopicsContext,
  caller: string,
  input: TopicCreate,
  meta: RequestMeta,
  raiseKey?: string,
  /** A ferret's own topic is compared with the open ones, its own and other ferrets' newest: on for a ferret (never the owner, never a plugin's raise key) unless a rig says false. */
  options: { readonly near?: boolean } = {},
): Promise<{ readonly id: AskId; readonly etag: string }> {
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
  return await createdOf(ctx, by, requestId, digestOf('topic.create', parsed), write, who, {
    raiseKey,
    ...(near
      ? {
          near: {
            reason: parsed.newItem?.reason,
            sentence: async () =>
              await topicRefusal(
                ctx,
                nearItems(
                  { title: write.title, ask: write.premise, from: by, card: undefined },
                  await nearTopics(ctx, by),
                ),
              ),
          },
        }
      : {}),
  });
}

/** The verdicts as a refusal may show them: the words of another ferret with every saved secret masked, and whether that ferret has ended. */
const readable = async (ctx: TopicsContext, verdicts: readonly NearVerdict[]): Promise<readonly NearVerdict[]> => {
  const theirs = verdicts.filter(verdict => !verdict.own);
  const masked = await maskedTexts(
    ctx,
    theirs.flatMap(({ item }) => [item.title, item.ask]),
  );
  const stands = await Promise.all(
    theirs.map(async ({ item }) => (item.from === undefined ? undefined : await standing(ctx, item.from))),
  );
  return verdicts.map(verdict => {
    const at = theirs.indexOf(verdict);
    if (at < 0) return verdict;
    const words = { title: masked[at * 2] ?? '', ask: masked[at * 2 + 1] ?? '' };
    const stand = stands[at];
    const gone =
      stand === undefined || stand.state === 'living'
        ? undefined
        : { how: howItStands(stand), ...(stand.above === undefined ? {} : { above: stand.above }) };
    return { ...verdict, item: { ...verdict.item, ...words, ...(gone === undefined ? {} : { gone }) } };
  });
};

/** The refusal that names open topics, as `fy` takes one: `T12`. */
export const topicRefusal = async (
  ctx: TopicsContext,
  verdicts: readonly NearVerdict[],
  door: 'item' | 'old' = 'old',
): Promise<string | undefined> =>
  nearRefusal(
    await readable(ctx, verdicts),
    item => topicReference(item.id as AskId),
    () => 'topic',
    door,
  );

/** What the way to join is read from, of an item that is not made yet. */
type NewItem = Parameters<typeof writtenParts>[0];

const TELLS_SQL = `SELECT ${TOLD_SQL} AS tells FROM ask_objects o WHERE o.ask_id = ? LIMIT 1`;

/**
 * The open ones of another living ferret that the new item `made` could stand with: by the join's rule of kinds, and none it refuses. One that cannot be
 * asked about is none: the refusal is what counts, and it stands without the way.
 */
const withJoins = async (
  ctx: TopicsContext,
  verdicts: readonly NearVerdict[],
  made: NewItem,
): Promise<readonly NearVerdict[]> =>
  await Promise.all(
    verdicts.map(async (verdict): Promise<NearVerdict> => {
      const { item, own } = verdict;
      if (own || item.page !== true || item.answered === true || item.gone !== undefined) return verdict;
      const id = numberOf(item.id);
      const mine = made.type === 'got-it' ? 'tells' : 'asks';
      const joins = async (): Promise<Joins | undefined> => {
        const [kind] = await ctx.deps.store.rows<{ tells: number }>({ sql: TELLS_SQL, params: [id] });
        const theirs = kind?.tells === 1 ? 'tells' : 'asks';
        if (kind === undefined || !standsWith(mine, theirs)) return undefined;
        const takes = mine === 'asks' ? await takesQuestion(ctx, id, writtenParts(made)) : await mayStand(ctx, id);
        if (!takes) return undefined;
        return mine === theirs ? mine : 'found';
      };
      const way = await joins().catch((): undefined => undefined);
      return way === undefined ? verdict : { ...verdict, item: { ...item, joins: way } };
    }),
  );

/** The refusal that names open items (and agendas in the old words, which keep their own verbs). `made` is a new item file. */
export const itemRefusal = async (
  ctx: TopicsContext,
  verdicts: readonly NearVerdict[],
  door: 'item' | 'old' = 'old',
  made?: NewItem,
): Promise<string | undefined> =>
  nearRefusal(
    made === undefined ? await readable(ctx, verdicts) : await withJoins(ctx, await readable(ctx, verdicts), made),
    item => `^${item.id}`,
    item => (item.page === true ? 'item' : 'agenda'),
    door,
  );

const TOPICS_READ = 'SELECT id, title, why, raiser FROM asks WHERE';
const OPEN_TOPICS = "kind = 'topic' AND state = 'open' AND raised_by = 'agent' AND raise_key IS NULL";
/** The open topics `by` raised, newest first (index `asks_raiser`). */
export const OWN_TOPICS_SQL = `${TOPICS_READ} raiser = ? AND ${OPEN_TOPICS} ORDER BY id DESC LIMIT 50`;
/** The newest open topics of every other ferret (index `asks_topics`, which holds topics alone, in this order: no scan and no sort). */
export const OTHER_TOPICS_SQL = `${TOPICS_READ} ${OPEN_TOPICS} AND raiser <> ? ORDER BY id DESC LIMIT ${String(OTHERS_READ)}`;

/** An open topic as these reads give it. */
interface TopicRow {
  readonly id: number;
  readonly title: string;
  readonly why: string;
  readonly raiser: string;
}

/** The newest open topics of every other ferret, whatever its project. */
export const othersTopics = async (ctx: TopicsContext, by: string): Promise<readonly TopicRow[]> =>
  await ctx.deps.store.rows<TopicRow>({ sql: OTHER_TOPICS_SQL, params: [by] });

/** What a near check compares a new topic of `by` with: its own open ones and those of the other ferrets of its project, at most 50 of each, newest first. */
export async function nearTopics(ctx: TopicsContext, by: string): Promise<readonly NearCandidate[]> {
  const [own, others] = await Promise.all([
    ctx.deps.store.rows<TopicRow>({ sql: OWN_TOPICS_SQL, params: [by] }),
    othersTopics(ctx, by).then(async rows => await newestOfNeighbours(ctx, by, rows)),
  ]);
  return [...own, ...others].map(row => ({
    id: idText(row.id),
    title: row.title,
    ask: row.why,
    from: row.raiser,
    card: undefined,
  }));
}

/** The newest open items of every other ferret (index `asks_sweep`: what is open has no closing time, so the rows stand in the order of their ids). */
export const otherItemsSql = (more: string, where = ''): string =>
  `SELECT a.id, a.title, a.why, a.raiser, ${more} FROM asks a INDEXED BY asks_sweep CROSS JOIN ask_objects o ON o.ask_id = a.id LEFT JOIN ask_requests r ON r.ask_id = a.id WHERE a.state = 'open' AND a.closed_at IS NULL AND a.kind = 'agenda' AND a.raised_by = 'agent' AND a.raise_key IS NULL AND r.ask_id IS NULL AND a.raiser <> ?${where} ORDER BY a.id DESC LIMIT ${String(OTHERS_READ)}`;
export const OTHER_ITEMS_SQL = otherItemsSql(
  "o.topic_id, json_type(o.body_json, '$.page') IS NOT NULL AS has_page, a.waiting = 'ferret' AS answered",
);

/** How long an answered question is still the one a new item may repeat: three days, a weekend with its evening before. */
const ANSWERED_FOR_MS = 72 * 60 * 60 * 1_000;

/**
 * What a new agenda of `by` may repeat: the open ferret-made agendas on the topic (the topic is in the query, so nothing is cut before the topic
 * is looked at), its own open ones on every topic and on none, and the newest open ones of the other ferrets of its project, wherever they stand.
 * A plugin's or the machine's agenda is never compared. With the open ones come those the owner answered in the last {@link ANSWERED_FOR_MS}:
 * what came of an answer, and what is asked anew, go on that same item. So do its own questions they put away as not needed in that time: asked again, they
 * would have to say no twice. A Got it they pressed or put away is over, so it is not one of them.
 */
export async function nearOpen(
  ctx: TopicsContext,
  by: string,
  topic: string | undefined,
): Promise<readonly NearCandidate[]> {
  type Row = {
    id: number;
    title: string;
    why: string;
    raiser: string;
    topic_id: number | null;
    has_page: number | null;
    answered: number;
    put_away?: number;
  };
  const others = await newestOfNeighbours(
    ctx,
    by,
    await ctx.deps.store.rows<Row>({ sql: OTHER_ITEMS_SQL, params: [by] }),
  );
  // The open ones come first, so what was answered never takes the place of one that is open.
  const order = "ORDER BY a.state = 'open' DESC, a.id DESC LIMIT 50";
  const since = new Date(Date.parse(ctx.deps.clock.now()) - ANSWERED_FOR_MS).toISOString();
  const base =
    "SELECT a.id, a.title, a.why, a.raiser, o.topic_id, json_type(o.body_json, '$.page') IS NOT NULL AS has_page, (a.state <> 'open' OR a.waiting = 'ferret') AS answered, a.state = 'dismissed' AS put_away FROM asks a JOIN ask_objects o ON o.ask_id = a.id LEFT JOIN ask_requests r ON r.ask_id = a.id WHERE a.kind = 'agenda' AND a.raised_by = 'agent' AND a.raise_key IS NULL AND r.ask_id IS NULL AND (a.state = 'open' OR (o.action IS NOT 'got-it' AND a.closed_at >= ? AND ((a.state = 'answered' AND a.close_reason IS NULL) OR (a.state = 'dismissed' AND a.close_reason = 'dismissed' AND a.raiser = ?))))";
  const { store } = ctx.deps;
  const rows: readonly Row[] =
    topic === undefined
      ? // A new topic with its first item, or an item with no topic: every topic of this ferret, the same joins (an item is told from an old agenda, a Request is never compared).
        await store.rows<Row>({ sql: `${base} AND a.raiser = ? ${order}`, params: [since, by, by] })
      : [
          // Any ferret's open agendas on this topic, and this ferret's own on any topic: two reads, each cut at 50.
          ...(await store.rows<Row>({
            sql: `${base} AND o.topic_id = ? ${order}`,
            params: [since, by, Number(topic.slice(1))],
          })),
          ...(await store.rows<Row>({
            sql: `${base} AND a.raiser = ? ${order}`,
            params: [since, by, by],
          })),
        ];
  const seen = new Set<number>();
  return [...(await ofNeighbours(ctx, by, rows)), ...others]
    .filter(row => !seen.has(row.id) && seen.add(row.id))
    .map(row => ({
      id: idText(row.id),
      title: row.title,
      ask: row.why,
      from: row.raiser,
      // An item on no topic stands under its own number (`no-topic.ts`), so it is never on this one. Only a row from before that has none at all.
      card: row.topic_id === null ? (row.raiser === by ? topic : undefined) : idText(row.topic_id),
      ...(row.has_page === 1 ? { page: true } : {}),
      ...(row.answered === 1 ? { answered: true } : {}),
      ...(row.put_away === 1 ? { putAway: true } : {}),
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

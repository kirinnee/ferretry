import {
  type AgendaRound,
  type AgendaRoundWrite,
  type ItemCreate,
  type ItemFact,
  ItemCreateSchema,
  type ItemReplace,
  ItemReplaceSchema,
  type TickInput,
  TickInputSchema,
  type TickResult,
  type AgendaRead,
  type ItemDocument,
  MAX_PART,
  NOT_NEEDED,
  doneStepsOf,
  itemWords,
  needOf,
  mergeTicks,
  withAnswerDone,
  pageOf,
  projectItem,
  requireOwner,
  type AskId,
  AskForbiddenError,
  AskNotFoundError,
  AskRefusedError,
  type AnswerInput,
  type AskRef,
  type RequestMeta,
  RequestMetaSchema,
  actorOf,
  checkRaiseAuthority,
  digestOf,
  isOwner,
  nextThread,
  requireOwnerOrRaiser,
  threadProblem,
  topicReference,
  askReference,
} from '../../../contract/v2/index.ts';
import { unwrap } from '../store/ports.ts';
import { answeredLike, likeNotice, likeOpen, likeSentence, nearlySame, type NearNew, sameTitled } from '../near.ts';
import { askedAgain, unchangedFields, unchangedLine } from '../unchanged.ts';
import {
  itemWithFact,
  comparedOfItem,
  comparedOfStored,
  inItemWords,
  itemTopicRequestId,
  optionsOf,
  toCompared,
} from './item.ts';
import { clipAtWord } from './clip-at-word.ts';
import { pointerProblem } from './pointer-step.ts';
import { idNumber, idText } from '../store/rows.ts';
import { storableText, UNSTORABLE_TEXT_MESSAGE } from '../../../contract/v2/text.ts';
import { COUNTS_AS_OPEN, MAX_OPEN_PER_FERRET } from '../store/statements.ts';
import { planLone } from '../hung/statements.ts';
import { type ObjectDb, type ObjectWrite, planObject, tickPage, wordingOfObject } from './statements.ts';
import {
  reused,
  FINISHED_LEAD,
  UNANSWERED_LEAD,
  RESULT_TAIL,
  mark,
  numberOf,
  type Who,
  whoOf,
  type StoredAgenda,
} from './service-parts.ts';
import { topicRowOf, fitsOrRefuse, objectOf, createdOf, type Made, replacedOf } from './write-parts.ts';
import { followedTopic } from './joining.ts';
import { noNeighbourSentence, takesItemsOf } from './neighbours.ts';
import { ownOpen } from './own-open.ts';
import { createTopic, likeTopic, nearTopics, nearOpen } from './topic-writes.ts';
import { ontoItsTwin, refusedAsAsked } from './twin.ts';
import { madeItsTopic, projectedOf } from './agenda-writes.ts';
import { standingOn } from './standing-items.ts';
import { readAgenda } from './reads.ts';
import {
  asksAnew,
  inOwnWords,
  lastAnswered,
  planWordsAtRound,
  questionOf,
  sleepsWithWords,
  turnAfter,
  waitsForThem,
} from './new-need.ts';
import { type TopicsContext, topicsOff } from './context.ts';
import { NO_TOPIC, type NewObjectWrite, topicOf } from './no-topic.ts';

/** A new `got-it` nobody has to press is no item (owner, 25 Dec 2026: "a topic is not an agenda"): one sentence says where it goes. */
const SAY_IT = 'if there is an answer or a result to read, leave `ack` out';
const ASKS_NOTHING = `This got-it asks nothing of the owner (ack: false), so it is not an item: ${SAY_IT}.`;
const ASKS_NOTHING_BUT_A_TOPIC = `This got-it asks nothing of the owner (ack: false), so it is not an item: what only stays true is a topic (\`fy topic new --file f\`, or \`fy topic put <id> --file f\`); ${SAY_IT}.`;

const refusePointer = (item: Pick<ItemDocument, 'type' | 'steps' | 'now'>): void => {
  const problem = pointerProblem({ ...item, need: needOf(item.now, item.type) });
  if (problem !== undefined) throw new AskRefusedError(problem, 'invalid');
};

/**
 * Creates an item: a topic when it names `newTopic` (one request makes both: the topic under an id derived from the request id, so a repeat
 * after a stop between the two finds the topic and makes only the item), then an agenda on it whose plain version is the projection and
 * whose `page` carries the rest. The writer is the owner, the topic's lead or its own raiser, as for any agenda, or another ferret of the same
 * project ({@link takesItemsOf}): its item stands there and stays its own, and nothing else on the topic moves.
 *
 * While topics are off no topic is made: `newTopic` (a file in the old words) is taken and left out, an item that names none is on none
 * (`no-topic.ts`), and one that names a topic that exists keeps that link. `topic` of the answer is then the item's own id.
 */
export async function createItem(
  ctx: TopicsContext,
  caller: string,
  input: ItemCreate,
  meta: RequestMeta,
  /** `near`: a ferret's item is compared with its own open ones, as `add` always was (felipe's check, one create at a time per ferret). */
  options: { readonly near?: boolean; readonly topicsOff?: true } = {},
): Promise<Made & { readonly topic: AskId; readonly hint?: string }> {
  const parsed = ItemCreateSchema.parse(input);
  const { requestId } = RequestMetaSchema.parse(meta);
  const by = actorOf(caller, meta.by, 'raise');
  const who = whoOf(by, caller);
  checkRaiseAuthority(who, by, caller);
  const near = (options.near ?? true) && who.raisedBy === 'agent' && !isOwner(by);
  const compared = near && parsed.newItem === undefined;
  const asked = askedOf(parsed.item);
  // Asked once: one write never sees topics both on and off.
  const off = topicsOff(ctx) || options.topicsOff === true;
  const newTopic = off ? undefined : parsed.item.newTopic;
  const make = async (queued: boolean) =>
    await itemCreatedOf(ctx, caller, parsed, newTopic, off, requestId, by, who, meta, near, queued);
  // A new topic is compared with the ferret's own topics, made, and given its item in ONE turn of the ferret's queue: two equal adds at once make one.
  const made =
    newTopic !== undefined && near
      ? await ctx.creates.run(`ferret:${by}`, async () => await make(true))
      : await make(false);
  const { said, ...item } = made;
  // With --new the ferret has looked at its own. The item stands: a join that is not possible, or a list that cannot be read, takes nothing back.
  const twin = compared ? await ontoItsTwin(ctx, by, item, asked).catch(() => undefined) : undefined;
  if (twin !== undefined) return twin;
  const hint = [
    said,
    ...(compared
      ? [
          await likeOwn(ctx, by, parsed.item, made.id).catch(() => undefined),
          await ownOpen(ctx, by, { ...parsed.item, id: made.id }).catch(() => undefined),
        ]
      : []),
  ].filter(each => each !== undefined);
  return { ...item, ...(hint.length === 0 ? {} : { hint: hint.join('\n') }) };
}

/** What an item asks, as it is compared with its ferret's others. */
const askedOf = (item: ItemCreate['item']): NearNew => ({
  title: item.title,
  ask: item.overview?.[0]?.text ?? item.title,
  tells: item.type === 'got-it',
});

/**
 * The sentence of a new item that looks like one of its own: a question like one the owner answered, a notice like one they have not pressed yet. Only told: it
 * is made, and nothing is joined.
 */
async function likeOwn(
  ctx: TopicsContext,
  by: string,
  item: ItemCreate['item'],
  made: AskId,
): Promise<string | undefined> {
  const asked = askedOf(item);
  const own = await nearOpen(ctx, by);
  if (asked.tells === true) {
    const unread = own.filter(other => other.tells === true && other.answered !== true && other.id !== made);
    const notice = likeOpen(asked, unread);
    return notice === undefined ? undefined : likeNotice(made, notice);
  }
  const like = answeredLike(asked, own);
  return like === undefined ? undefined : likeSentence(made, like);
}

async function itemCreatedOf(
  ctx: TopicsContext,
  caller: string,
  parsed: ItemCreate,
  wantedTopic: string | undefined,
  off: boolean,
  requestId: string,
  by: string,
  who: Who,
  meta: RequestMeta,
  near: boolean,
  queued: boolean,
): Promise<Made & { readonly topic: AskId; readonly said?: string }> {
  const { item } = parsed;
  const writer = meta.by === undefined ? {} : { by: meta.by };
  const asked = askedOf(item);
  const digest = digestOf('item.create', parsed);
  // A repeat of a request that made its item is answered from its stamp, before anything reads the switch: an item made while topics were off is
  // found again after they are on, and no topic is made for it.
  const seen = await ctx.deps.store.seen(by, requestId);
  if (seen !== undefined) {
    if (seen.digest !== digest) throw reused(requestId);
    const made = JSON.parse(seen.result) as Made;
    const stored = await ctx.deps.store.one<ObjectDb>(planObject(idNumber(made.id)));
    return { ...made, topic: stored?.topic_id == null ? made.id : idText(stored.topic_id) };
  }
  if (who.raisedBy === 'agent' && !isOwner(by) && item.type === 'got-it' && item.ack === false)
    throw new AskRefusedError(off ? ASKS_NOTHING : ASKS_NOTHING_BUT_A_TOPIC, 'invalid');
  if (who.raisedBy === 'agent' && !isOwner(by)) refusePointer(item);
  if (parsed.sameAs !== undefined)
    throw new AskRefusedError(
      `${askReference(parsed.sameAs.id)}: an item belongs to its ferret. Ask your own, and look only for doubles of your own`,
      'invalid',
    );
  // A new topic whose name an open one of this ferret has is that topic.
  const own =
    wantedTopic !== undefined && near && parsed.newItem === undefined && !(await madeItsTopic(ctx, by, requestId))
      ? await ownPlace(ctx, by, wantedTopic, asked)
      : undefined;
  const newTopic = own?.there === true ? undefined : wantedTopic;
  if (newTopic !== undefined) {
    // Before the topic exists: the ferret's cap of open asks and the stored size are checked, so a refusal never leaves an empty topic behind.
    const counted = await ctx.deps.store.rows<{ n: number }>({
      sql: `SELECT count(*) AS n FROM asks WHERE from_ferret = ? AND ${COUNTS_AS_OPEN} LIMIT 1`,
      params: [who.from ?? by],
    });
    if (who.raisedBy === 'agent' && (counted[0]?.n ?? 0) >= MAX_OPEN_PER_FERRET)
      throw new AskRefusedError(
        `${who.from ?? 'that ferret'} already has the most open asks it may (${MAX_OPEN_PER_FERRET}): answer or close one first`,
        'full',
      );
    const sketch = projectItem(item, { topic: 'A1', tabTitles: {} });
    const drawn = {
      kind: 'agenda' as const,
      title: item.title,
      premise: sketch.premise,
      context: sketch.context,
      document: {
        whereWeAre: sketch.whereWeAre,
        rounds: sketch.rounds,
        links: sketch.links,
        page: pageOf(sketch, { round: 1, done: {} }),
      },
      topicId: 0,
      urgency: item.urgency ?? 1,
    };
    fitsOrRefuse(ctx, drawn);
    const refused = near && parsed.newItem === undefined ? await refusedAsAsked(ctx, by, asked, drawn) : undefined;
    if (refused !== undefined) throw new AskRefusedError(refused, 'invalid');
  }
  const topic: AskId | undefined =
    newTopic === undefined
      ? await followedTopic(ctx, own?.there === true ? own.topic : item.topic)
      : (
          await createTopic(
            ctx,
            caller,
            {
              topic: {
                title: newTopic,
                // A topic's premise may not be empty: the item's own words, else the title.
                premise: asked.ask,
                context: '',
                tabs: [],
              },
              urgency: item.urgency ?? 1,
            },
            { requestId: itemTopicRequestId(requestId), ...writer },
            undefined,
            // compared just above, in this turn of the queue (and a repeat of this request must find its topic, not meet a check)
            { near: false },
          )
        ).id;
  const topicRow = topic === undefined ? undefined : await topicRowOf(ctx, topic);
  const leads = topicRow === undefined || isOwner(by) || topicRow.raiser === by || topicRow.from_ferret === by;
  if (!leads && !(who.raisedBy === 'agent' && (await takesItemsOf(ctx, by, topicRow)))) {
    throw new AskForbiddenError(
      (await noNeighbourSentence(ctx, by, topicRow)) ?? `"${by}" is neither the owner nor the lead of ${topic}`,
    );
  }
  const projection = await projectedOf(ctx, item, topic, by);
  const write: NewObjectWrite = {
    kind: 'agenda',
    title: item.title,
    premise: projection.premise,
    context: projection.context,
    document: {
      whereWeAre: projection.whereWeAre,
      rounds: projection.rounds,
      links: projection.links,
      page: pageOf(projection, { round: 1, done: {} }),
    },
    topicId: topicRow?.id ?? NO_TOPIC,
    urgency: item.urgency ?? 1,
  };
  fitsOrRefuse(ctx, write);
  const made = await createdOf(ctx, by, requestId, digest, write, who, {
    wake: topicRow?.kind === 'topic' ? topicRow.id : undefined,
    ...(near
      ? {
          near: {
            isNew: parsed.newItem !== undefined || newTopic !== undefined,
            reason: parsed.newItem?.reason,
            sentence: async () => await refusedAsAsked(ctx, by, asked, write),
          },
        }
      : {}),
    ...(queued ? { queued: true } : {}),
  });
  return { ...made, topic: topic ?? made.id, ...(own?.said === undefined ? {} : { said: own.said }) };
}

/** Where an item with a new topic goes instead of a second topic of that name, or the line about a topic of its own that only looks like it. */
async function ownPlace(
  ctx: TopicsContext,
  by: string,
  title: string,
  asked: NearNew,
): Promise<{ readonly there: boolean; readonly topic?: AskId; readonly said?: string }> {
  const topics = await nearTopics(ctx, by);
  const same = sameTitled(title, topics);
  if (same !== undefined) {
    const named = topicReference(same.id as AskId);
    return {
      there: true,
      topic: same.id as AskId,
      said: `${named} has this very name and is open, so the item is linked to it and no second topic was made.`,
    };
  }
  const like = likeOpen({ title, ask: asked.ask }, topics);
  return { there: false, ...(like === undefined ? {} : { said: likeTopic(like) }) };
}

/**
 * `done --result` on an agenda the caller raised: the item becomes a Got it holding the result, written through the one door
 * ({@link replaceItem}) under the etag just read. An open round he has not answered is replaced in place; an answered one stays, with his
 * answer, and the Got it is the next round; whether it waits for his press is `new-need.ts`'s to say (`ack`: he must see it). A Request (expiry, default, match) is never finished this way. The same words again are a no-op.
 */
export async function finishAgenda(
  ctx: TopicsContext,
  ref: AskRef,
  result: string,
  meta: RequestMeta & { readonly by: string },
  ack?: boolean,
): Promise<{ readonly finished: boolean; readonly hint?: string }> {
  const text = result.trim();
  if (text === '') throw new AskRefusedError('say what came out: --result "<a line or two>"', 'invalid');
  if (!storableText(text)) throw new AskRefusedError(UNSTORABLE_TEXT_MESSAGE, 'invalid');
  const read = await readAgenda(ctx, ref, { existing: false });
  if (read === undefined) throw new AskNotFoundError(ref);
  if (read.state !== 'open' && read.state !== 'answered')
    throw new AskRefusedError(`${ref} is ${read.state}: it takes no further rounds`, 'closed');
  if (read.request !== undefined)
    throw new AskRefusedError(
      `${ref} is a Request (it has an expiry): it ends with its own verbs, not with --result`,
      'invalid',
    );
  if ('answering' in read && read.answering === true)
    throw new AskRefusedError('an answer is being applied; read it again shortly', 'busy');
  const last = read.agenda.rounds.at(-1);
  const answered = last?.reply !== undefined;
  // A to-do they answered while steps are still open ends too, and says which were not done.
  const page = (
    read as {
      page?: {
        type: string;
        steps?: { id: string; text: string }[];
        ticks: { done: Record<string, string> };
      };
    }
  ).page;
  // The one answer to "which steps are done": their ticks, the steps picked in the reply, and a one-step list answered with its Got it.
  const finished =
    answered && page?.type === 'todo'
      ? doneStepsOf(page.steps as never, page.ticks as never, last?.reply?.answer as never)
      : undefined;
  const open = finished === undefined ? [] : (page?.steps ?? []).filter(step => !finished.has(step.id));
  // An item this verb already finished keeps its lead whatever he did since (his Got it moves the answer, never the sentence): the same
  // result again is nothing, and a different one rewrites only the result.
  const leads = [FINISHED_LEAD, `${UNANSWERED_LEAD}${read.agenda.title}. `];
  const kept = last?.action.type === 'got-it' ? leads.find(own => read.agenda.whereWeAre.startsWith(own)) : undefined;
  // A Got it written after their reply ("I look it up") asks nothing, so nothing was left unanswered. A question asked since is.
  // So was one that only told, when they pressed the yes that stood on it.
  const pressed = read.hung?.some(act => act.ended?.by !== undefined) === true;
  const replied =
    answered ||
    read.reply !== undefined ||
    (last?.action.type === 'got-it' && (pressed || lastAnswered(read.agenda.rounds) > 0));
  const lead = kept ?? (replied ? FINISHED_LEAD : `${UNANSWERED_LEAD}${read.agenda.title}. `);
  const storedWords = (page as { tabs?: { id: string; body?: string }[] } | undefined)?.tabs?.find(
    tab => tab.id === 'result',
  )?.body;
  // The first time told which steps were not done; the item holds no steps since, so a second result keeps that line.
  const undone =
    open.length > 0
      ? `\n\nNot done: ${open.map(step => `“${step.text}”`).join(', ')}.`
      : kept === undefined
        ? ''
        : (/\n\nNot done: “[^\n]*”\.$/u.exec(storedWords ?? read.agenda.whereWeAre)?.[0] ?? '');
  const words = `${lead}${text}${text.endsWith(undone) ? '' : undone}`;
  const where = words.length > MAX_PART ? clipAtWord(words, MAX_PART, RESULT_TAIL) : words;
  // A result that does not fit in a line keeps every word in a page of the item.
  const item = {
    topic: read.topic,
    title: read.agenda.title,
    type: 'got-it' as const,
    // What the item was about stays said over it; the rest belonged to the question.
    ...overviewKept(read),
    now: where,
    tabs: words.length > MAX_PART ? [{ id: 'result', title: 'What came out', body: words }] : NOT_NEEDED,
    after: 'Nothing is asked of you: it is finished.',
    ...(ack === undefined ? {} : { ack }),
    links: read.agenda.links,
  };
  // The same words again: already a Got it saying this (a long result is compared whole, from its page).
  if (kept !== undefined && (storedWords ?? read.agenda.whereWeAre) === words) return { finished: false };
  await replaceItem(ctx, 'asks', ref, { etag: read.etag, item } as never, meta, { ferret: false });
  // It may have done the rest since and said so: the line is the program's, so it is told that it stands, and how it goes.
  const stands = open.length === 0 && undone !== '' && !text.endsWith(undone);
  return {
    finished: true,
    ...(stands
      ? {
          hint: `${askReference(ref as AskId)} still says under your result: ${undone.trim()} If that is done by now, take the line out: fy agenda show ${ref} --yaml > f; change now${words.length > MAX_PART ? ' and the tab' : ''}; fy agenda put ${ref} --file f.`,
        }
      : {}),
  };
}

const overviewKept = (read: AgendaRead) => {
  const { overview } = itemWords({ ...read.agenda, page: read.page });
  return overview.length === 0 ? {} : { overview: [...overview] };
};

/** What a ferret does with an item the owner answered: the same words wherever the same question is refused. */
const WHAT_CAME_OF_IT = (ref: AskRef, answer: AnswerInput | undefined): string =>
  `Tell what came of it with \`fy agenda done ${ref} --result "<what came out>"\` (it could not be done: add \`--ack\`), or put something NEW you need on this same item: say in \`need\` what is new${
    inOwnWords(answer)
      ? '. If their words asked you something back, answer it in `now` and say in its last paragraph what is still open'
      : ''
  }`;

/**
 * Whether a sleeping item now asks what the owner already answered BEFORE the results written since: compared with the words that stood when
 * they answered. Words the store no longer holds are no proof, so the question passes: a real one is never swallowed.
 */
async function askedBefore(
  ctx: TopicsContext,
  id: number,
  stored: StoredAgenda,
  action: AgendaRound['action'],
  now: Parameters<typeof questionOf>[1],
): Promise<boolean> {
  const at = lastAnswered(stored.rounds);
  const was = await ctx.deps.store.one<{ content_json: string }>(planWordsAtRound(id, at));
  if (was === undefined) return false;
  const words = JSON.parse(was.content_json) as {
    title: string;
    document: Pick<StoredAgenda, 'whereWeAre' | 'page'>;
  };
  const then = {
    title: words.title,
    where: words.document.whereWeAre,
    need: needOfStored(words.document),
  };
  const { action: answered, reply } = stored.rounds[at - 1] as AgendaRound;
  return askedTwice({ action: answered, words: then }, { action, words: now }, reply?.answer);
}

interface Asked {
  readonly action: AgendaRound['action'];
  readonly words: Parameters<typeof questionOf>[1];
}

/**
 * Whether a question is the one they answered: word for word, or a choice they PRESSED that stands there again with the same answers and one word changed
 * (`nearlySame`). Their own words may have asked back, so after those a question is put again as its ferret likes.
 */
function askedTwice(then: Asked, now: Asked, theirs: AnswerInput | undefined): boolean {
  const partsOf = ({ action, words }: Asked) => ({
    type: action.type,
    question: questionOf(action.type, words, theirs),
    options: optionsOf(action),
  });
  if (askedAgain(partsOf(then), partsOf(now))) return true;
  if (now.action.type !== 'choice' || then.action.type !== 'choice' || theirs === undefined || inOwnWords(theirs))
    return false;
  const [before, after] = [partsOf(then), partsOf(now)];
  return (
    JSON.stringify(before.options ?? []) === JSON.stringify(after.options ?? []) &&
    nearlySame(
      { title: then.words.title, ask: then.words.need ?? '' },
      { title: now.words.title, ask: now.words.need ?? '' },
    )
  );
}

/** What a stored item asked, in words: an item of before kept it by itself. */
const needOfStored = (stored: Pick<StoredAgenda, 'whereWeAre' | 'page'>): string | undefined =>
  stored.page?.overview === undefined ? stored.page?.need : needOf(stored.whereWeAre, stored.page.type);

/** The line for an item the owner answered whose `now` came back as they read it. */
const SAME_AFTER_ANSWER =
  'The owner answered this, and `now` says word for word what they read before: say in it what their answer changed.';

/**
 * The file with the tabs of the questions that stand with this item (`standing-items.ts`), as the join wrote them: its ferret's file may not hold one, and
 * the owner would answer a question whose words are gone. Its ferret cannot take them away; an Undo of the join does.
 */
async function withStandingTabs(
  ctx: TopicsContext,
  id: number,
  stored: StoredAgenda,
  item: ItemReplace['item'],
): Promise<ItemReplace['item']> {
  const tabs = stored.page?.tabs ?? [];
  if (tabs.length === 0) return item;
  const standing = new Set((await standingOn(ctx.deps.store, id)).map(each => each.tab));
  const kept = tabs.flatMap(tab =>
    standing.has(tab.id) && 'body' in tab ? [{ id: tab.id, title: tab.title, body: tab.body }] : [],
  );
  if (kept.length === 0) return item;
  const written = Array.isArray(item.tabs) ? item.tabs.filter(tab => !standing.has(tab.id)) : [];
  return { ...item, tabs: [...written, ...kept] } as ItemReplace['item'];
}

/**
 * Rewrites an item whole, under the etag a read printed, in the agenda's own queue. The words go to the plain version again and the page is
 * built again; his ticks are NOT in the file: they are merged here from the stored page (kept for the same round and a step that still exists)
 * so a rewrite never drops them, and a rewrite after a reply adds the next round with none. The type may change; ticks go with the steps.
 */
export async function replaceItem(
  ctx: TopicsContext,
  caller: string,
  ref: AskRef,
  input: ItemReplace,
  meta: RequestMeta,
  options: { readonly ferret?: boolean } = {},
): Promise<{
  readonly etag: string;
  readonly changed: boolean;
  readonly hadTicked?: readonly string[];
  readonly detailChanged?: readonly string[];
  readonly hint?: string;
}> {
  const parsed = ItemReplaceSchema.parse(input);
  const { requestId } = RequestMetaSchema.parse(meta);
  const by = actorOf(caller, meta.by, 'patch');
  const { item } = parsed;
  // A `newTopic` left in the file is left out: the item has its place.
  // `step:<id>` in still-true says a ticked step reworded is the same job; every other name is a field.
  const sameJob = new Set((parsed.stillTrue ?? []).filter(name => name.startsWith('step:')).map(name => name.slice(5)));
  const hadTicked: string[] = [];
  const detailChanged: string[] = [];
  const said: { line?: string | undefined } = {};
  const replaced = await replacedOf(
    ctx,
    by,
    requestId,
    digestOf('item.replace', [ref, parsed]),
    ref,
    'agenda',
    parsed.etag,
    async row => {
      requireOwnerOrRaiser(by, row.raiser);
      if (!isOwner(by)) refusePointer(item);
      if (row.state !== 'open' && row.state !== 'answered')
        throw new AskRefusedError(`${ref} is ${row.state}: it takes no further rounds`, 'closed');
      const object = await objectOf(ctx, row.id);
      if (object.answering !== null)
        throw new AskRefusedError('an answer is being applied; read it again shortly', 'busy');
      if (object.request_json !== null)
        throw new AskRefusedError(
          `${ref} carries request fields (expiry, yes, match): it is written with today's body, not as an item`,
          'invalid',
        );
      if (object.topic_id === null) throw new AskRefusedError('the topic of an item cannot change', 'invalid');
      const topic = idText(object.topic_id);
      const stored = JSON.parse(object.body_json) as StoredAgenda;
      const answered = row.state === 'answered';
      const projection = await projectedOf(
        ctx,
        await withStandingTabs(ctx, row.id, stored, item),
        topic,
        by,
        (stored.page?.tabs ?? []).flatMap(tab => ('fromRequest' in tab ? [tab.fromRequest] : [])),
      );
      const current = projection.rounds[0];
      const last = stored.rounds.at(-1) as AgendaRound;
      const written0 = answered ? stored.rounds.length + 1 : stored.rounds.length;
      // The status of the list stays across rewrites: his ticks AND what his answer finished (steps picked inside it, a one-step Got it).
      const answeredTicks =
        answered && row.answer_json !== null && row.closed_at !== null && stored.page !== undefined
          ? withAnswerDone(
              stored.page.steps,
              stored.page.ticks,
              JSON.parse(row.answer_json) as never,
              row.closed_at as never,
            )
          : stored.page?.ticks;
      const merged = mergeTicks(answeredTicks, stored.page?.steps, written0, projection.page.steps, sameJob);
      if (merged.problems.length > 0) throw new AskRefusedError(merged.problems.join('; '), 'invalid');
      // His order: the status of the list stays across rewrites. The same list may come back while a step of it is still open; all ticked and sent, it is asked again.
      const stepsOpen = (projection.page.steps ?? []).some(step => !Object.hasOwn(merged.ticks.done, step.id));
      // The answer that stands on the last answered round: the row's while it is answered, else the one filed with its round.
      const theirs =
        answered && row.answer_json !== null
          ? (JSON.parse(row.answer_json) as AnswerInput)
          : stored.rounds[lastAnswered(stored.rounds) - 1]?.reply?.answer;
      const then = { title: row.title, where: stored.whereWeAre, need: needOfStored(stored) };
      const now = {
        title: item.title,
        where: projection.whereWeAre,
        need: needOf(item.now, item.type),
      };
      if (
        answered &&
        !stepsOpen &&
        // A list with steps that are all done and sent is asked again only by a step that is new or reworded: a new title, a detail or a step taken out is the same list.
        ((projection.page.steps?.length ?? 0) > 0 ||
          askedTwice({ action: last.action, words: then }, { action: current.action, words: now }, theirs))
      )
        throw new AskRefusedError(
          (projection.page.steps?.length ?? 0) > 0
            ? `the owner already answered this list, and the item sleeps. ${WHAT_CAME_OF_IT(ref, theirs)}. If it is the same job a second time, give each step a new id`
            : `the owner already answered this, and the item sleeps. ${WHAT_CAME_OF_IT(ref, theirs)}`,
          'invalid',
        );
      // Asleep with a result on it, or back for a Got it they have not pressed: the question of before is answered either way.
      const told =
        sleepsWithWords(row) || (!answered && last.action.type === 'got-it' && lastAnswered(stored.rounds) > 0);
      // What asks nothing anew (a list they left a step of open) is only written.
      const page = pageOf(projection, merged.ticks);
      const anew = asksAnew(current.action, page, stored.page);
      if (told && anew && (await askedBefore(ctx, row.id, stored, current.action, now)))
        throw new AskRefusedError(
          `the owner already answered this, and the item sleeps. ${WHAT_CAME_OF_IT(ref, theirs)}`,
          'invalid',
        );
      const written: readonly AgendaRoundWrite[] = [
        ...stored.rounds
          .slice(0, answered ? stored.rounds.length : -1)
          .map(round => ({ action: round.action, after: round.after })),
        current,
      ];
      const problem = threadProblem(stored.rounds, answered, written);
      if (problem !== undefined) throw new AskRefusedError(problem, 'invalid');
      const reply =
        answered && row.answer_json !== null
          ? {
              at: row.closed_at as never,
              by: row.answered_by ?? 'owner',
              answer: JSON.parse(row.answer_json) as never,
            }
          : undefined;
      const rounds = nextThread(stored.rounds, reply, written);
      hadTicked.push(...merged.hadTicked);
      detailChanged.push(...merged.detailChanged);
      const bare = (value: unknown): string => {
        const { ticks: _ticks, ...rest } = (value ?? {}) as { ticks?: unknown };
        return JSON.stringify(rest);
      };
      const pageChanged = stored.page === undefined || bare(stored.page) !== bare(page);
      const write: ObjectWrite = {
        kind: 'agenda',
        title: item.title,
        premise: projection.premise,
        context: projection.context,
        document: { whereWeAre: projection.whereWeAre, rounds, links: projection.links, page },
        topicId: object.topic_id,
        urgency: item.urgency ?? row.urgency,
      };
      if (options.ferret === true) {
        const was = comparedOfStored(topic, row, stored);
        const now = comparedOfItem(item);
        const changed = wordingOfObject(write) !== row.wording || pageChanged;
        // Lines that stay true through every rewrite are not compared (`comparedOfItem`): naming them is right, and asks nothing.
        const claimed = (parsed.stillTrue ?? [])
          .filter(name => !name.startsWith('step:'))
          .map(toCompared)
          .filter(name => name !== 'premise' || (was.premise ?? now.premise) !== undefined);
        const unchanged = unchangedFields(was, now);
        const line =
          answered && unchanged.includes('whereWeAre') && !claimed.includes('whereWeAre')
            ? SAME_AFTER_ANSWER
            : unchangedLine(unchanged, claimed, changed);
        said.line =
          line === undefined
            ? undefined
            : inItemWords(
                line,
                item.steps !== undefined ? 'steps' : item.sections !== undefined ? 'sections' : 'fields',
              );
      }
      const parent = answered ? await ctx.deps.store.ask(object.topic_id as number) : undefined;
      return {
        write,
        reopen: answered,
        turn: turnAfter(row, waitsForThem(anew, item.ack)),
        wake: parent?.kind === 'topic' ? parent.id : undefined,
        pageChanged,
      };
    },
  );
  return {
    ...replaced,
    ...(hadTicked.length === 0 ? {} : { hadTicked: [...hadTicked] }),
    ...(detailChanged.length === 0 ? {} : { detailChanged: [...detailChanged] }),
    ...hintOf([
      // Read after the write, so a repeat whose first answer was lost hears it too. The words are written: what cannot be read now takes nothing back.
      await staysWhere(ctx, ref, item.topic).catch(() => undefined),
      replaced.changed ? said.line : undefined,
    ]),
  };
}

/**
 * What the owner says on an item counts for the work of its topic, so a rewrite never moves it: the words are written, and a file that names another topic is told
 * where the item stays.
 */
async function staysWhere(ctx: TopicsContext, ref: AskRef, wanted: AskId | undefined): Promise<string | undefined> {
  const named = await followedTopic(ctx, wanted);
  if (named === undefined) return undefined;
  const object = await objectOf(ctx, numberOf(ref));
  if (object.topic_id === null || named === idText(object.topic_id)) return undefined;
  const stays = `${askReference(ref as AskId)} stays ${topicOf(object) === undefined ? 'with no topic' : `linked to ${topicReference(idText(object.topic_id))}`}`;
  return (await ctx.deps.store.ask(numberOf(named)))?.kind === 'topic'
    ? `${stays}, not ${topicReference(named)}: a rewrite does not change that link. What is about the other topic is an item of its own.`
    : `${stays}: ${named} is no topic.`;
}

const hintOf = (lines: readonly (string | undefined)[]): { readonly hint?: string } => {
  const said = lines.filter(line => line !== undefined);
  return said.length === 0 ? {} : { hint: said.join('\n') };
};

/**
 * HIS tick: one step of the current round, done or not. Only the owner ticks (a ferret, its lead included, cannot), inside the item's own
 * queue, and it is an ordinary answer to nothing: no version moves, no version row is written, no turn starts, nothing is recorded as an
 * answer. It has its own time in the page and is announced, so a second device redraws.
 */
export async function tickItem(
  ctx: TopicsContext,
  caller: string,
  ref: AskRef,
  input: TickInput,
  meta: RequestMeta,
): Promise<TickResult> {
  const parsed = TickInputSchema.parse(input);
  const { requestId } = RequestMetaSchema.parse(meta);
  const by = actorOf(caller, meta.by, 'patch');
  requireOwner(by, 'Ticking a step');
  const digest = digestOf('item.tick', [ref, parsed]);
  return (await ctx.receipts.once(by, requestId, digest, async () => {
    return await ctx.deps.asks.exclusive(ref, async () => {
      const { store, clock } = ctx.deps;
      const seen = await store.seen(by, requestId);
      if (seen !== undefined) {
        if (seen.digest !== digest) throw reused(requestId);
        return JSON.parse(seen.result) as TickResult;
      }
      const row = await store.ask(numberOf(ref));
      if (row === undefined || row.kind !== 'agenda') throw new AskNotFoundError(ref);
      if (row.state !== 'open')
        throw new AskRefusedError(`${ref} is ${row.state}: its steps are not ticked any more`, 'closed');
      const object = await objectOf(ctx, row.id);
      if (object.answering !== null)
        throw new AskRefusedError('an answer is being applied; tick again shortly', 'busy');
      const stored = JSON.parse(object.body_json) as StoredAgenda;
      const page = stored.page;
      if (page?.steps === undefined) throw new AskRefusedError(`${ref} has no steps to tick`, 'invalid');
      if (parsed.round !== stored.rounds.length)
        throw new AskRefusedError(
          `round ${parsed.round} is not the current round (${stored.rounds.length}): read ${ref} again`,
          'stale',
        );
      const shownStep = page.steps.find(step => step.id === parsed.step);
      if (shownStep === undefined)
        throw new AskRefusedError(`${ref} has no step "${parsed.step}" in this round: read the item again`, 'stale');
      // The words he saw: a rewrite that came first changed the job under that id, so his tap must not land on it.
      if (shownStep.text !== parsed.text)
        throw new AskRefusedError(
          `step "${parsed.step}" of ${ref} now says «${shownStep.text}», not «${parsed.text}»: read the item again`,
          'stale',
        );
      const have = Object.hasOwn(page.ticks.done, parsed.step);
      if (have === parsed.done) {
        const same: TickResult = {
          round: parsed.round,
          step: parsed.step,
          done: parsed.done,
          changed: false,
          ...(page.ticks.at === undefined ? {} : { at: page.ticks.at }),
        };
        return same;
      }
      const at = clock.now();
      const done = { ...page.ticks.done };
      if (parsed.done) done[parsed.step] = at as never;
      else delete done[parsed.step];
      const result: TickResult = { round: parsed.round, step: parsed.step, done: parsed.done, changed: true, at };
      const committed = await store.commit({
        request: { caller: by, requestId, digest, result: JSON.stringify(result) },
        statements: [
          tickPage({
            id: row.id,
            version: row.version,
            round: parsed.round,
            ticks: { round: parsed.round, at, done },
          }),
        ],
        changes: [mark(row.id)],
      });
      if (!committed.ok && committed.error.kind === 'stale')
        throw new AskRefusedError(`${ref} changed while you ticked it: read it again`, 'stale');
      const answer = unwrap(committed);
      if (!answer.replayed) ctx.deps.publish.changed({ ask: idText(row.id) });
      return JSON.parse(answer.result) as TickResult;
    });
  })) as TickResult;
}

/**
 * A fact the program knows goes on the item in which `by` told its result ({@link itemWithFact}), through the one door and under the etag just read:
 * a write in between is refused there, and the caller tries again.
 */
export async function addFact(
  ctx: TopicsContext,
  ref: AskRef,
  fact: ItemFact,
  meta: RequestMeta & { readonly by: string },
): Promise<boolean> {
  const read = await readAgenda(ctx, ref, { existing: false });
  // One that was joined is read on the other item, which is another ferret's: no fact is put on that one.
  if (read === undefined || read.lead !== meta.by || read.joinedInto !== undefined) return false;
  const item = itemWithFact(read, fact);
  if (item === undefined) return false;
  return (await replaceItem(ctx, 'asks', ref, { etag: read.etag, item } as never, meta, { ferret: false })).changed;
}

/** What waits for the owner's yes, belongs to this ferret and stands on none of its items. */
export async function loneYes(
  ctx: TopicsContext,
  ferret: string,
): Promise<{ readonly kind: string; readonly thing: string } | undefined> {
  const [row] = ((await ctx.deps.store.rows<{ readonly thing: string }>(planLone(ferret))) ?? []) as readonly {
    readonly thing: string;
  }[];
  const [kind, thing] = row?.thing.split('/') ?? [];
  return kind === undefined || thing === undefined ? undefined : { kind, thing };
}

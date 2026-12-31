import {
  type AgendaCreate,
  type AgendaRaise,
  AgendaRaiseSchema,
  AgendaCreateSchema,
  raisedWithTabs,
  type AgendaReplace,
  AgendaReplaceSchema,
  type ItemDocument,
  type Projection,
  MAX_CONTEXT,
  NOT_NEEDED,
  projectItem,
  type AgendaAction,
  type AskId,
  AskForbiddenError,
  AskRefusedError,
  type AskRef,
  type OneOffInput,
  OneOffSchema,
  type OneOffRef,
  type RaiseMeta,
  RaiseMetaSchema,
  type RequestMeta,
  RequestMetaSchema,
  oneOffHash,
  oneOffKey,
  oneOffTopicKey,
  StandingTopicSchema,
  type StandingTopicInput,
  standingTopicKey,
  type TopicBody,
  actorOf,
  checkRaiseAuthority,
  digestOf,
  etagOf,
  hungThingOf,
  isOwner,
  nextThread,
  notYourRequest,
  ONE_TAB_EACH,
  REQUEST_WAITING,
  requestMark,
  requireOwnerOrRaiser,
  roundProblem,
  type StoredRequest,
  threadProblem,
  whichRequest,
} from '../../../contract/v2/index.ts';
import { planFerretsOfRequest, planWaitingRequests } from '../hung/statements.ts';
import { nearItems } from '../near.ts';
import { askedAgain, changedAnything, stillTrueProblem, unchangedFields } from '../unchanged.ts';
import { itemTopicRequestId } from './item.ts';
import { idText } from '../store/rows.ts';
import { type ObjectDb, type ObjectWrite, planObject, wordingOfObject } from './statements.ts';
import { type CreateOptions, numberOf, whoOf, type StoredAgenda } from './service-parts.ts';
import { topicRowOf, fitsOrRefuse, requestOfStored, objectOf, createdOf, replacedOf } from './write-parts.ts';
import { endOf, followedTopic } from './joining.ts';
import { createTopic, itemRefusal, nearOpen, replaceTopic } from './topic-writes.ts';
import { asksTheOwner, lastAnswered, turnAfter, waitsForThem } from './new-need.ts';
import { type TopicsContext, topicsOff } from './context.ts';
import {
  NAME_THE_AGENDAS_TOPIC,
  NO_TOPIC,
  type NewObjectWrite,
  requireNoneAllowed,
  requireSameTopic,
} from './no-topic.ts';

/**
 * Creates an agenda on a topic: the topic must exist and be open, and the writer is the owner, the topic's lead or the topic's own raiser.
 * With no topic named it is on none (`no-topic.ts`): while topics are off, and from a daemon part at any time.
 */
export async function createAgenda(
  ctx: TopicsContext,
  caller: string,
  input: AgendaCreate,
  meta: RequestMeta,
  raiseKey?: string,
  /** Who waits on it, when that is not the writer (a daemon part raising for a ferret). */
  waiter?: string,
  /** `plugin`: the writer is a plugin acting as itself on a topic that is somebody else's (the board asking its question on the topic a task belongs to). */
  options: {
    readonly plugin?: boolean;
    readonly near?: boolean;
    readonly tabs?: AgendaRaise['tabs'];
    readonly offer?: CreateOptions['offer'];
    readonly about?: CreateOptions['about'];
  } = {},
): Promise<{ readonly id: AskId; readonly etag: string }> {
  const parsed = AgendaCreateSchema.parse(input);
  const { requestId } = RequestMetaSchema.parse(meta);
  const by = actorOf(caller, meta.by, 'raise');
  const who = whoOf(by, caller);
  checkRaiseAuthority(who, by, caller);
  const named = await followedTopic(ctx, parsed.agenda.topic);
  // A repeat of a request that made one while topics were off is answered from its stamp (`createdOf`), not refused.
  if (named === undefined && (await ctx.deps.store.seen(by, requestId)) === undefined)
    requireNoneAllowed(topicsOff(ctx), who, NAME_THE_AGENDAS_TOPIC);
  const topic = named === undefined ? undefined : await topicRowOf(ctx, named);
  const mayWrite =
    topic === undefined ||
    isOwner(by) ||
    topic.raiser === by ||
    topic.from_ferret === by ||
    (options.plugin === true && who.raisedBy === 'daemon');
  if (!mayWrite) throw new AskForbiddenError(`"${by}" is neither the owner nor the lead of ${named}`);
  const { agenda } = parsed;
  const tabbed = options.tabs === undefined ? undefined : raisedWithTabs(agenda, options.tabs);
  const write: NewObjectWrite = {
    kind: 'agenda',
    title: agenda.title,
    premise: agenda.premise,
    context: tabbed?.context ?? agenda.context,
    document: {
      whereWeAre: agenda.whereWeAre,
      rounds: agenda.rounds,
      links: agenda.links,
      ...(tabbed === undefined ? {} : { page: tabbed.page }),
    },
    topicId: topic?.id ?? NO_TOPIC,
    urgency: parsed.urgency,
    ...(parsed.request === undefined
      ? {}
      : {
          request: requestOfStored(
            ctx,
            parsed.request,
            who,
            caller,
            waiter ?? by,
            agenda.rounds[0]?.action as AgendaAction,
          ),
        }),
  };
  fitsOrRefuse(ctx, write);
  // An agenda written on an ARCHIVED topic brings the topic back, in the same transaction as the agenda.
  const near =
    (options.near ?? true) &&
    who.raisedBy === 'agent' &&
    !isOwner(by) &&
    raiseKey === undefined &&
    waiter === undefined &&
    options.plugin !== true &&
    parsed.request === undefined;
  return await createdOf(
    ctx,
    by,
    requestId,
    digestOf('agenda.create', tabbed === undefined ? parsed : { ...parsed, tabs: options.tabs }),
    write,
    who,
    {
      wake: topic?.kind === 'topic' ? topic.id : undefined,
      raiseKey,
      offer: options.offer,
      about: options.about,
      ...(near
        ? {
            near: {
              reason: parsed.newItem?.reason,
              ...(named === undefined ? {} : { scope: named }),
              sentence: async () =>
                itemRefusal(
                  nearItems(
                    {
                      title: agenda.title,
                      ask: agenda.premise,
                      card: named,
                      tells: agenda.rounds.at(-1)?.action.type === 'got-it',
                    },
                    await nearOpen(ctx, by, named),
                  ),
                ),
            },
          }
        : {}),
    },
  );
}

/** What `raiseAgenda` makes an agenda with: `createAgenda` without its context. */
type CreateAgenda = (...args: DropFirst<Parameters<typeof createAgenda>>) => ReturnType<typeof createAgenda>;
type DropFirst<T extends readonly unknown[]> = T extends readonly [unknown, ...infer Rest] ? Rest : never;

/**
 * An agenda a plugin raises under a raise key of its own, ONCE per key: a second raise (a retry, a second task that needs the same
 * answer) finds the agenda the key made and returns it, so the same question is never asked twice and never conflicts with itself.
 * Created like any agenda (`createAgenda`: the topic must be open, the writer the topic's own raiser).
 */
export async function raiseAgenda(
  ctx: TopicsContext,
  caller: string,
  input: AgendaRaise,
  meta: RaiseMeta,
  /** The service's own `createAgenda`: the one door, so a case that wraps it sees this raise too. */
  create: CreateAgenda = (...args) => createAgenda(ctx, ...args),
  /** The ferret whose work it is about: its chat has it, and its own open item holds it when that shows what it is the yes to. */
  ferret?: string,
): Promise<AskId> {
  const parsed = RaiseMetaSchema.parse(meta);
  const key = parsed.raiseKey;
  if (key === undefined) throw new AskRefusedError('an agenda a plugin raises names its raiseKey', 'invalid');
  const found = async (): Promise<AskId | undefined> => {
    const known = await ctx.deps.store.keyed(caller, key);
    return known === undefined ? undefined : idText(known.id);
  };
  const known = await found();
  if (known !== undefined) return known;
  const { tabs, ...agenda } = AgendaRaiseSchema.parse(input);
  // Only the yes to a thing can stand on an item: its raise key says to what.
  const thing = ferret === undefined ? undefined : hungThingOf({ raiser: caller, raiseKey: key });
  try {
    return (
      await create(
        caller,
        agenda,
        { requestId: parsed.requestId, ...(parsed.by === undefined ? {} : { by: parsed.by }) },
        key,
        undefined,
        {
          plugin: true,
          tabs,
          about: ferret,
          offer:
            thing === undefined || ferret === undefined
              ? undefined
              : {
                  ...{ ferret, also: parsed.alsoOn ?? [], kind: thing.kind, thing: thing.thing },
                  inner: parsed.onItemOnly === true,
                },
        },
      )
    ).id;
  } catch (error) {
    // Another copy of this raise made it between the look and the insert: its agenda is the answer.
    const raced = error instanceof AskRefusedError && error.code === 'full' ? await found() : undefined;
    if (raced === undefined) throw error;
    return raced;
  }
}

/**
 * A one-off request's OWN small topic and its agenda, made once per `key` (a code, a sign-in, a full disk: D19): the same two ids
 * come back however often it is raised, even after a crash between the two writes. The agenda carries the raise key
 * {@link oneOffKey}, so its producer finds it again (`find({ key })`) to close it when the request ends; the request itself stays
 * with the producer. The topic is made under a key of its own too ({@link oneOffTopicKey}), so a create that stopped after the topic
 * is finished by the next call for the same key: the topic found, its words written whole again when the retry words it differently
 * (never a second topic), and the agenda made on it. While topics are off the agenda is made alone, on no topic, under the same key: made
 * once, whatever the switch says when it is raised again.
 */
export async function oneOff(
  ctx: TopicsContext,
  caller: string,
  input: OneOffInput,
  meta: { readonly by?: string } = {},
  /** The service's own `createAgenda`: the one door, so a case that wraps it sees this raise too. */
  create: CreateAgenda = (...args) => createAgenda(ctx, ...args),
): Promise<OneOffRef> {
  const parsed = OneOffSchema.parse(input);
  // Every id below is made from a short hash of the WHOLE key: the key may hold a slash and be as long as a raise key may, and neither fits a request id.
  const hash = oneOffHash(parsed.key);
  const key = oneOffKey(parsed.key);
  const known = await ctx.deps.store.keyed(caller, key);
  if (known !== undefined) {
    const found = await objectOf(ctx, known.id);
    return { topic: idText(found.topic_id as number), agenda: idText(known.id) };
  }
  const by = meta.by === undefined ? {} : { by: meta.by };
  const topic = topicsOff(ctx) ? undefined : (await oneOffTopicOf(ctx, caller, parsed, hash, by)).id;
  const agenda = await create(
    caller,
    {
      agenda: {
        title: parsed.title,
        ...(topic === undefined ? {} : { topic }),
        premise: parsed.premise,
        context: parsed.context,
        whereWeAre: parsed.premise,
        rounds: [{ action: { type: 'got-it' }, after: parsed.after }],
        links: { tasks: [], artifacts: [] },
      },
      urgency: parsed.urgency,
    },
    { requestId: `oneoff:${hash}:agenda`, ...by },
    key,
  );
  return { topic: topic ?? agenda.id, agenda: agenda.id };
}

/**
 * A standing topic, once per key: found by its raise key, else made (the owner's own words stay if he edited them). A retry after a
 * stop between the lookup and the write is the same request id, so it is the same topic.
 */
export async function standingTopic(
  ctx: TopicsContext,
  caller: string,
  input: StandingTopicInput,
  meta: { readonly by?: string } = {},
): Promise<AskId> {
  const parsed = StandingTopicSchema.parse(input);
  const key = standingTopicKey(parsed.key);
  const known = await ctx.deps.store.keyed(caller, key);
  // A standing topic the owner joined into another is found at the end of its chain: the next plan question goes there.
  if (known !== undefined) return idText(await endOf(ctx, known.id));
  const by = meta.by === undefined ? {} : { by: meta.by };
  const made = await createTopic(
    ctx,
    caller,
    { topic: { title: parsed.title, premise: parsed.premise, context: parsed.context, tabs: [] }, urgency: 1 },
    { requestId: `standing:${oneOffHash(parsed.key)}`, ...by },
    key,
  );
  return made.id;
}

/** The one-off's own topic: made once per key; one a stopped create left alone is found, and takes the retry's words (whole write). */
async function oneOffTopicOf(
  ctx: TopicsContext,
  caller: string,
  parsed: ReturnType<typeof OneOffSchema.parse>,
  hash: string,
  by: { readonly by?: string },
): Promise<{ readonly id: AskId }> {
  const words = { title: parsed.title, premise: parsed.premise, context: parsed.context };
  const key = oneOffTopicKey(parsed.key);
  const left = await ctx.deps.store.keyed(caller, key);
  if (left === undefined)
    return await createTopic(
      ctx,
      caller,
      { topic: { ...words, tabs: [] }, urgency: parsed.urgency },
      { requestId: `oneoff:${hash}:topic`, ...by },
      key,
    );
  // A topic that was joined into another meanwhile is not written again: its number leads to the end of the chain.
  const end = await endOf(ctx, left.id);
  if (end !== left.id) return { id: idText(end) };
  const id = idText(left.id);
  if (left.title !== words.title || left.why !== words.premise || (left.context ?? '') !== words.context) {
    const stored = JSON.parse((await objectOf(ctx, left.id)).body_json) as TopicBody;
    await replaceTopic(
      ctx,
      caller,
      id,
      { etag: etagOf(id, left.version), topic: { ...stored, ...words } },
      { requestId: `oneoff:${hash}:topic:v${left.version}`, ...by },
    );
  }
  return { id };
}

export async function replaceAgenda(
  ctx: TopicsContext,
  caller: string,
  ref: AskRef,
  input: AgendaReplace,
  meta: RequestMeta,
  options: { readonly ferret?: boolean } = {},
): Promise<{ readonly etag: string; readonly changed: boolean }> {
  const parsed = AgendaReplaceSchema.parse(input);
  const { requestId } = RequestMetaSchema.parse(meta);
  const by = actorOf(caller, meta.by, 'patch');
  return await replacedOf(
    ctx,
    by,
    requestId,
    digestOf('agenda.replace', [ref, parsed]),
    ref,
    'agenda',
    parsed.etag,
    async row => {
      requireOwnerOrRaiser(by, row.raiser);
      if (row.state !== 'open' && row.state !== 'answered')
        throw new AskRefusedError(`${ref} is ${row.state}: it takes no further rounds`, 'closed');
      const object = await objectOf(ctx, row.id);
      // The round is being answered (the raiser is applying the owner's reply): a whole write now could replace the round it answers.
      if (object.answering !== null)
        throw new AskRefusedError('an answer is being applied; read it again shortly', 'busy');
      requireSameTopic(object, await followedTopic(ctx, parsed.agenda.topic), topicsOff(ctx), {
        moved: 'the topic of an agenda cannot change',
        unnamed: NAME_THE_AGENDAS_TOPIC,
      });
      const stored = JSON.parse(object.body_json) as StoredAgenda;
      const answered = row.state === 'answered';
      // An item with a page is refused for a changed old-shape write further down (naming the `fy agenda` verbs): its still-true sentence would send the ferret in a circle.
      if (options.ferret === true && stored.page === undefined) {
        // A ferret's whole write names what it left as it was: an empty part is "left out" (never compared, never named).
        // The round the ferret is rewriting in place carries options, a recommendation or form fields too: they are compared like the words.
        const sameRound = parsed.agenda.rounds.length === stored.rounds.length;
        const shape = (action: unknown) => {
          const found = action as
            | { type?: string; options?: unknown[]; recommended?: string; fields?: unknown[] }
            | undefined;
          return {
            options: found?.type === 'choice' ? found.options : undefined,
            recommendation: found?.type === 'choice' ? found.recommended : undefined,
            fields: found?.type === 'form' ? found.fields : undefined,
          };
        };
        const was = {
          premise: row.why,
          context: row.context ?? '',
          whereWeAre: stored.whereWeAre,
          ...(sameRound ? shape((stored.rounds.at(-1) as { action?: unknown } | undefined)?.action) : {}),
        };
        const now = {
          premise: parsed.agenda.premise,
          context: parsed.agenda.context,
          whereWeAre: parsed.agenda.whereWeAre,
          ...(sameRound ? shape(parsed.agenda.rounds.at(-1)?.action) : {}),
        };
        // The owner answered a choice or a form: the same question with the same options is not asked a second time.
        if (answered && !sameRound) {
          const before = (
            stored.rounds.at(-1) as
              | { action?: { type: string; why?: string; options?: unknown[]; fields?: unknown[] } }
              | undefined
          )?.action;
          const next = parsed.agenda.rounds.at(-1)?.action as
            | { type: string; why?: string; options?: unknown[]; fields?: unknown[] }
            | undefined;
          if (
            before !== undefined &&
            next !== undefined &&
            askedAgain(
              { type: before.type, question: row.why, options: before.options ?? before.fields },
              { type: next.type, question: parsed.agenda.premise, options: next.options ?? next.fields },
            )
          )
            throw new AskRefusedError(
              'the owner already answered this question with these options: change the question or the options, or finish with a Got it',
              'invalid',
            );
        }
        const unchanged = unchangedFields(was, now);
        const changed =
          changedAnything(was, now) ||
          row.title !== parsed.agenda.title ||
          JSON.stringify(stored.rounds) !== JSON.stringify(parsed.agenda.rounds) ||
          JSON.stringify(stored.links) !== JSON.stringify(parsed.agenda.links);
        const claimed = parsed.stillTrue ?? [];
        const unsaid = stillTrueProblem(unchanged, claimed, changed, 'fy', ref, { stored: was, written: now });
        if (unsaid !== undefined)
          throw new AskRefusedError(unsaid.replace(' agenda put ', ' agenda doc put '), 'invalid');
      }
      const problem = threadProblem(stored.rounds, answered, parsed.agenda.rounds);
      if (problem !== undefined) throw new AskRefusedError(problem, 'invalid');
      // A Request's expiry, default, yes and match are checked against EVERY round written, not only the first.
      const asked = object.request_json === null ? undefined : (JSON.parse(object.request_json) as StoredRequest);
      const lastAction = parsed.agenda.rounds.at(-1)?.action;
      const unfit = asked === undefined || lastAction === undefined ? undefined : roundProblem(asked, lastAction);
      if (unfit !== undefined) throw new AskRefusedError(unfit, 'invalid');
      const movesOn = answered && parsed.agenda.rounds.length > stored.rounds.length;
      // A Request whose cause ended is terminal: a new round never brings it back into the owner's stack (it would stay there, ended).
      if (movesOn && asked?.ended !== undefined)
        throw new AskRefusedError(`that Request ended (${asked.ended.reason}): raise it again`, 'closed');
      // The owner's reply was to the agenda AS IT STOOD: whatever trusts an answered agenda (a gate that reads its title and links)
      // must read the same words the owner did. So an answered agenda changes only by adding the next round, which reopens it.
      if (answered && !movesOn) {
        const { agenda } = parsed;
        if (
          agenda.title !== row.title ||
          agenda.premise !== row.why ||
          agenda.context !== (row.context ?? '') ||
          JSON.stringify(agenda.links) !== JSON.stringify(stored.links)
        )
          throw new AskRefusedError('that agenda was answered as it stood: add a round to change it', 'closed');
      }
      const reply =
        movesOn && row.answer_json !== null
          ? {
              at: row.closed_at as never,
              by: row.answered_by ?? 'owner',
              answer: JSON.parse(row.answer_json) as never,
            }
          : undefined;
      const { agenda } = parsed;
      const write: ObjectWrite = {
        kind: 'agenda',
        title: agenda.title,
        premise: agenda.premise,
        context: agenda.context,
        document: {
          whereWeAre: agenda.whereWeAre,
          rounds: nextThread(stored.rounds, reply, agenda.rounds),
          links: agenda.links,
        },
        topicId: object.topic_id,
        urgency: row.urgency,
      };
      // A round written after a reply brings an archived topic back, in the same transaction as the round: only when the agenda's
      // topic row IS a topic (an old item is one under its own id, and has nothing to wake), exactly as createAgenda reads it.
      // An item with a page is written through the item door: this old way would write the document WITHOUT the page and drop his ticks.
      // The same words stay "no change" (the hash leaves the page out), so a file that changes nothing is still accepted.
      if (stored.page !== undefined && wordingOfObject(write) !== row.wording)
        throw new AskRefusedError(
          `${ref} is an item with a page (steps, his ticks): write it as one file with \`fy agenda show ${ref} --yaml > f\`, edit f, \`fy agenda put ${ref} --file f\`; this older way would drop the page and his ticks`,
          'invalid',
        );
      const parent = movesOn && object.topic_id !== null ? await ctx.deps.store.ask(object.topic_id) : undefined;
      // A ferret's own round follows the one rule of whose turn it is; a part of the machine and a Request keep their way: the owner's.
      const turn =
        row.raised_by === 'agent' && asked === undefined && lastAction !== undefined
          ? turnAfter(
              row,
              waitsForThem(
                asksTheOwner(lastAction),
                reply?.answer ?? stored.rounds[lastAnswered(stored.rounds) - 1]?.reply?.answer,
                undefined,
              ),
            )
          : undefined;
      return { write, reopen: movesOn, turn, wake: parent?.kind === 'topic' ? parent.id : undefined };
    },
  );
}

/** Whether this request id already made a topic (a `newTopic` item that stopped between its two writes): a repeat finishes it, never meets its own topic. */
export async function madeItsTopic(ctx: TopicsContext, by: string, requestId: string): Promise<boolean> {
  return (await ctx.deps.store.seen(by, itemTopicRequestId(requestId))) !== undefined;
}

/** Whether the topic holds any agenda at all, open or closed: a topic with none is one a stopped `newTopic` left behind. */
export async function hasAgendas(ctx: TopicsContext, topic: string): Promise<boolean> {
  const rows = await ctx.deps.store.rows<{ ask_id: number }>({
    sql: 'SELECT ask_id FROM ask_objects INDEXED BY ask_objects_topic WHERE topic_id = ? LIMIT 1',
    params: [numberOf(topic)],
  });
  return rows.length > 0;
}

/** The titles of a topic's pages by id (a topic's tabs, or what an old item's tabs were written with): what a `from-topic` line names. */
async function pageTitlesOf(ctx: TopicsContext, topic: number): Promise<Readonly<Record<string, string>>> {
  const object = await ctx.deps.store.one<ObjectDb>(planObject(topic));
  if (object === undefined) return {};
  const tabs = (JSON.parse(object.body_json) as { tabs?: readonly { id: string; title: string }[] }).tabs ?? [];
  return Object.fromEntries(tabs.map(tab => [tab.id, tab.title]));
}

/** The item with the number of the Request that waits wherever its ferret wrote `waiting`. */
async function withRequestNumbers(ctx: TopicsContext, by: string, item: ItemDocument): Promise<ItemDocument> {
  if (
    item.tabs === NOT_NEEDED ||
    !item.tabs.some(tab => 'from-request' in tab && tab['from-request'] === REQUEST_WAITING)
  )
    return item;
  const waiting = (await ctx.deps.store.rows<{ id: number }>(planWaitingRequests(by))).map(row => idText(row.id));
  const [only] = waiting;
  if (only === undefined || waiting.length > 1) throw new AskRefusedError(whichRequest(waiting), 'invalid');
  return {
    ...item,
    tabs: item.tabs.map(tab =>
      'from-request' in tab && tab['from-request'] === REQUEST_WAITING ? { ...tab, 'from-request': only } : tab,
    ),
  };
}

/**
 * Whether an item of `by` may show each Request it names: it must BE one (the program says so, `requestMark`), and belong to this ferret or to one it started, by the
 * rule its chat is read with (`planFerretsOfRequest`): what stands there as its Request can stand on its item.
 * One sentence for all that may not, so nobody learns here whether another ferret's exists. What an item shows already it goes on showing.
 */
async function requireShownRequests(
  ctx: TopicsContext,
  by: string,
  item: ItemDocument,
  shownBefore: readonly string[],
): Promise<void> {
  for (const tab of item.tabs === NOT_NEEDED ? [] : item.tabs) {
    if (!('from-request' in tab) || shownBefore.includes(tab['from-request'])) continue;
    const ref = tab['from-request'];
    const row = await ctx.deps.store.ask(numberOf(ref));
    const mark =
      row === undefined
        ? undefined
        : requestMark({ type: row.kind, raisedBy: row.raised_by, raiser: row.raiser, raiseKey: row.raise_key });
    if (mark === undefined || !(isOwner(by) || (await belongsTo(ctx, by, numberOf(ref)))))
      throw new AskRefusedError(notYourRequest(ref), 'invalid');
  }
}

/** Whether a Request belongs to `by` or to a ferret it started. */
async function belongsTo(ctx: TopicsContext, by: string, request: number): Promise<boolean> {
  const ferrets = (await ctx.deps.store.rows<{ ferret: string | null }>(planFerretsOfRequest(request)))
    .map(row => row.ferret)
    .filter(ferret => ferret !== null);
  if (ferrets.includes(by)) return true;
  for (const ferret of ferrets) if ((await ctx.deps.isLeadOf?.(by, ferret)) === true) return true;
  return false;
}

/** The projection of an item, or the sentence that refuses it: every page of its topic it shows must be one the topic has (an item on none shows none: the shape refuses it), and the plain version must fit. */
export async function projectedOf(
  ctx: TopicsContext,
  written: ItemDocument,
  topic: AskId | undefined,
  by: string,
  shownBefore: readonly string[] = [],
): Promise<Projection> {
  const item = await withRequestNumbers(ctx, by, written);
  // Once more behind the numbers: `waiting` and `A12` can be the same one.
  const shows =
    item.tabs === NOT_NEEDED ? [] : item.tabs.flatMap(tab => ('from-request' in tab ? [tab['from-request']] : []));
  if (new Set(shows).size !== shows.length) throw new AskRefusedError(ONE_TAB_EACH, 'invalid');
  await requireShownRequests(ctx, by, item, shownBefore);
  const titles = topic === undefined ? {} : await pageTitlesOf(ctx, numberOf(topic));
  for (const tab of item.tabs === NOT_NEEDED ? [] : item.tabs)
    if ('from-topic' in tab && titles[tab['from-topic']] === undefined)
      throw new AskRefusedError(
        `${topic} has no page "${tab['from-topic']}" to show: name one of its pages`,
        'invalid',
      );
  const projection = projectItem(item, { topic: topic ?? '', tabTitles: titles });
  if (projection.context.length > MAX_CONTEXT)
    throw new AskRefusedError(
      `the plain version of this item is ${projection.context.length} characters and holds at most ${MAX_CONTEXT}: shorten it`,
      'too_large',
    );
  return projection;
}

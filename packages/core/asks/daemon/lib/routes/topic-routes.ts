import {
  ApiError,
  type ApiResponse,
  type CallContext,
  NoEffectError,
  decodeParameter,
  jsonResponse,
  queryValue,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import {
  type AgendaCreate,
  type AskId,
  AgendaCreateSchema,
  type RequestMeta,
  AgendaReplaceSchema,
  AgendaAnswerBodySchema,
  ANSWER_IN_APP,
  AskForbiddenError,
  type ItemCreate,
  ItemCreateSchema,
  ItemReplaceSchema,
  TickInputSchema,
  eitherBody,
  AskIdSchema,
  ClosedCursorSchema,
  TopicCreateSchema,
  TopicReplaceSchema,
  TopicCloseSchema,
  TopicJoinSchema,
  ITEM_JOIN_ROUTE_KEYS,
  type ItemJoinRouteKey,
  ItemJoinSchema,
  TOPIC_OWNER_WRITE_HEADER,
  TOPIC_ROUTE_KEYS,
  type TopicRouteKey,
  isOwner,
  requireOwner,
} from '../../../contract/v2/index.ts';
import { ferretOf } from '@ferretry/core-gate/contract';
import { z } from 'zod';
import { type AgendaOn, refuseWhileOff } from '../agenda-off.ts';
import { refuseTopicWhileOff, type TopicsOn } from '../topics-off.ts';
import { type RefuseRaise, raiseRefusal, wordsOfAgenda, wordsOfItem } from '../background-raise.ts';
import { NO_SUB_FERRETS, type SubFerretDirectory } from '../sub-ferret/index.ts';
import { contextTooPoor, neverHeld, SentBack } from '../topics/context-cold.ts';
import { loneSentence, namesTask } from '../topics/lone-yes.ts';
import { firstTabProblem } from '../topics/first-tab-words.ts';
import { APPEND_HINT, onlyAppended } from '../topics/append-only.ts';
import { headerProblem } from '../topics/header-limit.ts';
import type { TopicsService } from '../topics/service.ts';
import { parseBody } from './body.ts';
import { actorId, refusal, requestIdOf } from './ask-routes.ts';

type Call = CallContext;

/** What the ferret writes on the item (`fy agenda reply`): its words, nothing else. Kept here: it is the door's own and no other part reads it. */
const ItemReplySchema = z.strictObject({ text: z.string().min(1).max(4_000) });

const notThere = (): never => {
  throw new NoEffectError(404, 'not found', 'not-found');
};

/** Whom the words of a reply go to, for the device that gave it: it stands them in that ferret's chat before they arrive there. */
const whom = ({ told, send }: { readonly told?: string | null; readonly send?: string }) => ({
  ...(told === undefined ? {} : { told }),
  // A line or a reply to an item that was joined goes as another send than the device made for it.
  ...(send === undefined ? {} : { send }),
});

const pathId = (call: Call): string => {
  const parsed = AskIdSchema.safeParse(decodeParameter(call.params.get('id') ?? ''));
  if (!parsed.success) throw new NoEffectError(400, 'the id in the path is not an ask id', 'invalid');
  return parsed.data;
};

/**
 * The routes of the two objects (`/v1/topics…`, `/v1/agendas…`): create, read and replace a topic or an agenda, and answer an
 * agenda round. A write is the WHOLE document (PUT with the etag read); there is no append route. `service` acts as the `asks`
 * transport, so the actor this route resolved is the one the store believes, and the store's own rules (the owner, the topic's
 * lead, the raiser) are the last word. Existing items read through the same routes as the objects they imply; only the owner
 * and a paired device read those (an old ask carries what a ferret's board is allowed to show, and this route has no board).
 */
export function topicRoutes(
  service: TopicsService,
  /** What makes an agenda: the topics service itself, or the Requests service that joins a Request to the one already raised for its problem. */
  createWith?: (caller: string, body: AgendaCreate, meta: RequestMeta, near: boolean) => Promise<object>,
  /** The near check and the still-true check on a ferret's writes. On unless a rig that writes the same thing many times says `false`. */
  checks = true,
  /** Who started whom: a sub-ferret raises nothing for the owner, the same refusal as `add` with flags. */
  subFerrets?: SubFerretDirectory,
  /** Whether agenda mode is on for a ferret: off, its own new item is refused (never a Request). */
  agendaOn?: AgendaOn,
  /** Whether topics are on for a ferret: off, its own new topic is refused, `newTopic` inside an item too. */
  topicsOn?: TopicsOn,
  /** Refuses what a helper or a background ferret puts before the owner, and hands the words to its lead; absent, the plain refusal of a helper. */
  refuseRaise: RefuseRaise = raiseRefusal({ subFerrets: subFerrets ?? NO_SUB_FERRETS }),
) {
  const create =
    createWith ??
    ((caller: string, body: AgendaCreate, meta: RequestMeta, near: boolean) =>
      service.createAgenda(caller, body, meta, undefined, undefined, { near }));
  const guarded =
    (handle: (call: Call) => Promise<ApiResponse>): RouteHandler =>
    async call => {
      try {
        return await handle(call);
      } catch (error) {
        return refusal(error);
      }
    };
  const existing = (call: Call): boolean => isOwner(actorId(call));
  /** Whether the call comes from an app over the MCP server: by what it IS (its credential), never by its name. */
  const inChat = (call: Call): boolean => call.credential?.tokenClass === 'connector';

  /**
   * The limit of a header, held for a FERRET's own write only (`checks` on, never the owner; a daemon part raising through the service never
   * comes here). One sentence names every part that is too long, refused 400 `invalid` before anything is stored.
   */
  const headersHeld = (by: string, headers: Parameters<typeof headerProblem>[0]): void => {
    if (!checks || isOwner(by)) return;
    const problem = headerProblem(headers);
    if (problem !== undefined) throw new NoEffectError(400, problem, 'invalid');
  };

  const sentBack = new SentBack();
  const hinted = new SentBack();
  /** The first tab of every item is short, and one that asks can be read by somebody with no clue: held for a FERRET's own write as the headers are. */
  const contextHeld = async (by: string, item: ItemCreate['item'], isNew = false): Promise<void> => {
    if (!checks || isOwner(by)) return;
    const long = firstTabProblem(item);
    if (long !== undefined) throw new NoEffectError(400, long, 'invalid');
    // A poor one goes back ONCE, with the sentence of what is missing; the same item again goes through (never held: urgent, a sign-in, a password).
    // So does a new one that names no task while a plan of this ferret waits on no item: beside it the owner would be asked the same thing twice.
    const alone = isNew && !neverHeld(item) && !namesTask(item) ? await service.loneYes(by) : undefined;
    const why = [contextTooPoor(item), alone === undefined ? undefined : loneSentence(alone)].filter(
      each => each !== undefined,
    );
    if (why.length > 0 && sentBack.first(`${by}|${item.title}`))
      throw new NoEffectError(400, why.join('. '), 'invalid');
  };

  /** The item is written: a look at its own question beside a plan that fails takes nothing back, and the clock looks again and logs it. */
  const pressed = async (by: string, id: AskId): Promise<{ readonly etag?: string; readonly hint?: string }> =>
    isOwner(by) ? {} : await service.onePress(id).catch(() => ({}));

  /**
   * An item written through the one door. A sub-ferret raises nothing for the owner. The near checks (the item against the ferret's own open ones,
   * a new topic against its own topics, the topic a stopped write left behind) are the service's, inside the ferret's one-at-a-time queue, so two
   * equal adds at once make one; a repeat of a request finds what it made and is never refused.
   */
  const itemCreated = async (body: ItemCreate, by: string, requestId: string): Promise<object> => {
    if (!isOwner(by)) {
      await refuseRaise(by, () => wordsOfItem(body.item));
      await refuseWhileOff(agendaOn, by);
    }
    // One that stands with another ferret's is not put beside anything.
    await contextHeld(by, body.item, body.sameAs === undefined);
    // Topics off for this ferret: no topic is made, `newTopic` is left out and the item stands on none, as when the whole plugin is off.
    const topicsOff = !isOwner(by) && topicsOn !== undefined && !(await topicsOn(by).catch(() => true));
    const made = await service.createItem(
      'asks',
      body,
      { requestId, by },
      { near: checks, ...(topicsOff ? { topicsOff: true as const } : {}) },
    );
    const press = await pressed(by, made.id);
    const hint = [press.hint, made.hint].filter(each => each !== undefined).join('\n');
    return { ...made, ...press, ...(hint === '' ? {} : { hint }) };
  };

  return {
    'POST /v1/topics': guarded(async call => {
      const body = await parseBody(call.request, TopicCreateSchema);
      if (!isOwner(actorId(call))) await refuseTopicWhileOff(topicsOn, actorId(call));
      headersHeld(actorId(call), { premise: body.topic.premise, context: body.topic.context });
      return jsonResponse(
        await service.createTopic('asks', body, { requestId: requestIdOf(call), by: actorId(call) }, undefined, {
          near: checks,
        }),
      );
    }),
    'GET /v1/topics': guarded(async call => {
      const state = queryValue(call.request, 'state');
      const limit = queryValue(call.request, 'limit');
      const cursor = queryValue(call.request, 'cursor');
      return jsonResponse(
        await service.topics('asks', {
          ...(state === 'archived' ? { state: ['archived' as const] } : {}),
          ...(limit === undefined ? {} : { limit: Number(limit) }),
          ...(cursor === undefined ? {} : { cursor }),
        }),
      );
    }),
    'GET /v1/topic-overview': guarded(async call => {
      const ferret = queryValue(call.request, 'ferret');
      return jsonResponse(await service.topicCards('asks', ferret === undefined ? {} : { ferret }));
    }),
    'GET /v1/topics/:id': guarded(async call => {
      const read = await service.readTopic(pathId(call) as never, { existing: existing(call) });
      return read === undefined ? notThere() : jsonResponse(read);
    }),
    'GET /v1/topics/:id/previous': guarded(async call => {
      const read = await service.previousTopic(pathId(call) as never);
      return read === undefined ? notThere() : jsonResponse(read);
    }),
    // The owner closes a topic (it is archived, a ferret's new work on it is refused) and opens it again; nobody else may.
    'POST /v1/topics/:id/close': guarded(async call => {
      const body = await parseBody(call.request, TopicCloseSchema);
      return jsonResponse(await service.closeTopic(actorId(call), pathId(call) as never, body.why));
    }),
    // A lead joins topics it leads into one (the owner too) and takes the join back: one commit each, and a line for the owner to Undo.
    'POST /v1/topics/:id/merge': guarded(async call => {
      const body = await parseBody(call.request, TopicJoinSchema);
      return jsonResponse(await service.joinTopics(actorId(call), pathId(call) as never, body));
    }),
    'POST /v1/topics/:id/unmerge': guarded(async call =>
      jsonResponse(await service.unjoinTopic(actorId(call), pathId(call) as never)),
    ),
    'POST /v1/topics/:id/open': guarded(async call =>
      jsonResponse(await service.openTopic(actorId(call), pathId(call) as never)),
    ),
    // What ferrets tidied up by themselves, newest first, each with whether Undo can still take it back.
    'GET /v1/tidy': guarded(async call => {
      const ask = queryValue(call.request, 'ask');
      const limit = queryValue(call.request, 'limit');
      const ferret = queryValue(call.request, 'ferret');
      const number = ask === undefined ? undefined : Number(ask.replace(/^[A-Za-z#]+/u, ''));
      if (number !== undefined && !Number.isSafeInteger(number))
        throw new ApiError(400, `ask must be the number of a topic, as A12: "${ask ?? ''}" is not`, 'invalid');
      const count = limit === undefined ? undefined : Number(limit);
      if (count !== undefined && !(Number.isSafeInteger(count) && count > 0))
        throw new ApiError(400, `limit must be a whole number above 0: "${limit ?? ''}" is not`, 'invalid');
      return jsonResponse(
        await service.tidyLines({
          ...(number === undefined ? {} : { ask: number }),
          ...(count === undefined ? {} : { limit: count }),
          ...(ferret === undefined ? {} : { ferret, by: actorId(call) }),
        }),
      );
    }),
    // A lead ferret deletes a topic of its own (or of a ferret below it), the owner any: out of every list at once, back for 30 days.
    'POST /v1/topics/:id/delete': guarded(async call => {
      const body = await parseBody(call.request, TopicCloseSchema);
      return jsonResponse(await service.deleteTopic(actorId(call), pathId(call) as never, body.why));
    }),
    'PUT /v1/topics/:id': guarded(async call => {
      const body = await parseBody(call.request, TopicReplaceSchema);
      headersHeld(actorId(call), { premise: body.topic.premise, context: body.topic.context });
      if (call.request.headers.get(TOPIC_OWNER_WRITE_HEADER) === '1')
        requireOwner(actorId(call), 'Topic autonomy and pinned suggestions');
      const by = actorId(call);
      const ferret = checks && !isOwner(by);
      // What stood before, read only for a ferret's write: an append-only write earns one hint per ferret and topic (never a refusal).
      const before = ferret
        ? await service.readTopic(pathId(call) as never, { existing: false }).catch(() => undefined)
        : undefined;
      const written = await service.replaceTopic(
        'asks',
        pathId(call) as never,
        body,
        { requestId: requestIdOf(call), by },
        { ferret },
      );
      const appended =
        written.changed &&
        before !== undefined &&
        onlyAppended(before.topic.tabs, body.topic.tabs) &&
        hinted.first(`${by}|${pathId(call)}`);
      return jsonResponse(appended ? { ...written, hint: APPEND_HINT } : written);
    }),
    'POST /v1/agendas': guarded(async call => {
      const either = await parseBody(call.request, eitherBody(AgendaCreateSchema, ItemCreateSchema));
      const by = actorId(call);
      if (either.door === 'item') return jsonResponse(await itemCreated(either.body, by, requestIdOf(call)));
      if (!isOwner(by) && either.body.request === undefined) {
        await refuseRaise(by, () => wordsOfAgenda(either.body));
        await refuseWhileOff(agendaOn, by);
      }
      return jsonResponse(await create('asks', either.body, { requestId: requestIdOf(call), by }, checks));
    }),
    'GET /v1/agendas': guarded(async call => {
      const topic = queryValue(call.request, 'topic');
      // `?ferret=<id>` instead of a topic: the open items that ferret raised, each with its topic. A ferret reads only its own.
      const ferret = queryValue(call.request, 'ferret');
      if (topic === undefined && ferret !== undefined) {
        const caller = ferretOf(call);
        if (caller !== undefined && caller !== ferret)
          throw new NoEffectError(403, 'a ferret reads only its own items', 'forbidden');
        const [agendas, standing, own] = await Promise.all([
          service.ownAgendas(ferret),
          service.ownStanding(ferret),
          service.ownTopics(ferret),
        ]);
        // The ferret's own open topics, each as a topic read gives it, so a page that lists them needs no route of the Topics plugin.
        // While topics are off the field is left out and `topicsOff` says why (an older daemon says nothing).
        // The page of `fy agenda all` is printed after a compaction, where the words of the start stand again: it says how the switch is NOW.
        const mode = await agendaOn?.(ferret).catch(() => undefined);
        return jsonResponse({
          agendas,
          ...(standing.length === 0 ? {} : { standing }),
          ...(mode === undefined ? {} : { agendaMode: mode ? 'on' : 'off' }),
          ...(own === undefined
            ? { topicsOff: true }
            : {
                topics: own.topics,
                ...(own.unread.length === 0 ? {} : { topicsUnread: own.unread }),
                ...(own.more ? { topicsMore: true } : {}),
                ...(own.others === undefined ? {} : { othersTopics: own.others }),
              }),
        });
      }
      if (topic === undefined) throw new NoEffectError(400, 'name the topic: ?topic=A12', 'invalid');
      const parsed = AskIdSchema.safeParse(topic);
      if (!parsed.success) throw new NoEffectError(400, 'the topic is not an ask id', 'invalid');
      const before = queryValue(call.request, 'before');
      // The closed list goes on from a PLACE in the order it is shown in (`<instant>~A12`); every other list from an id.
      const closed = queryValue(call.request, 'state') === 'closed';
      const parsedBefore =
        before === undefined
          ? undefined
          : closed
            ? ClosedCursorSchema.safeParse(before)
            : AskIdSchema.safeParse(before);
      if (parsedBefore !== undefined && !parsedBefore.success)
        throw new NoEffectError(
          400,
          closed ? 'before is not a closed-list place (<instant>~A12)' : 'before is not an ask id',
          'invalid',
        );
      const limit = queryValue(call.request, 'limit');
      if (limit !== undefined && !/^[1-9][0-9]{0,2}$/u.test(limit))
        throw new NoEffectError(400, 'limit is a whole number from 1', 'invalid');
      return jsonResponse(
        await service.agendas(parsed.data, queryValue(call.request, 'state'), {
          ...(limit === undefined ? {} : { limit: Number(limit) }),
          ...(parsedBefore?.success === true ? { before: parsedBefore.data } : {}),
        }),
      );
    }),
    'GET /v1/agendas/:id': guarded(async call => {
      const chat = inChat(call);
      // An old ask has no whole read over the MCP server: it is read there from its ferret's list, which leaves out what it must not say.
      const read = await service.readAgenda(pathId(call) as never, { existing: existing(call) && !chat, inChat: chat });
      return read === undefined ? notThere() : jsonResponse(read);
    }),
    'GET /v1/agendas/:id/previous': guarded(async call => {
      const read = await service.previousAgenda(pathId(call) as never);
      return read === undefined ? notThere() : jsonResponse(read);
    }),
    'GET /v1/agendas/:id/talk': guarded(async call => {
      // An app over the MCP server reads the item as it stands now, and not what was said before.
      const read = inChat(call) ? undefined : await service.talk(pathId(call) as never);
      return read === undefined ? notThere() : jsonResponse(read);
    }),
    'PUT /v1/agendas/:id': guarded(async call => {
      const either = await parseBody(call.request, eitherBody(AgendaReplaceSchema, ItemReplaceSchema));
      const meta = { requestId: requestIdOf(call), by: actorId(call) };
      if (either.door === 'item') {
        await contextHeld(meta.by, either.body.item);
        const written = await service.replaceItem('asks', pathId(call) as never, either.body, meta, {
          ferret: checks && !isOwner(meta.by),
        });
        return jsonResponse({ ...written, ...(await pressed(meta.by, pathId(call) as never)) });
      }
      const body = either.body;
      return jsonResponse(
        await service.replaceAgenda(
          'asks',
          pathId(call) as never,
          body,
          { requestId: requestIdOf(call), by: actorId(call) },
          { ferret: checks && !isOwner(actorId(call)) },
        ),
      );
    }),
    // His tick on a step of the current round: the owner only, moves no version and starts no turn (it is never an answer).
    'PUT /v1/agendas/:id/ticks': guarded(async call => {
      const body = await parseBody(call.request, TickInputSchema);
      return jsonResponse(
        await service.tickItem('asks', pathId(call) as never, body, {
          requestId: requestIdOf(call),
          by: actorId(call),
        }),
      );
    }),
    // A ferret joins items of its own into one (a lead also those below it, the owner any) and takes a join back; what waits for the owner stays open.
    'POST /v1/agendas/:id/merge': guarded(async call => {
      const body = await parseBody(call.request, ItemJoinSchema);
      return jsonResponse(await service.joinItems(actorId(call), pathId(call) as never, body));
    }),
    'POST /v1/agendas/:id/unmerge': guarded(async call =>
      jsonResponse(await service.unjoinItem(actorId(call), pathId(call) as never)),
    ),
    // A ferret answers the owner's question back on the item itself; the question and its options stay as they are.
    'POST /v1/agendas/:id/reply': guarded(async call => {
      const body = await parseBody(call.request, ItemReplySchema);
      return jsonResponse(
        await service.replyToAsked('asks', pathId(call) as never, body, {
          requestId: requestIdOf(call),
          by: actorId(call),
        }),
      );
    }),
    'POST /v1/agendas/:id/answer': guarded(async call => {
      const body = await parseBody(call.request, AgendaAnswerBodySchema);
      if ('more' in body) {
        // A line, not an answer. A chat outside the app sends its own messages, so it has no use for this door.
        if (inChat(call)) throw new AskForbiddenError(ANSWER_IN_APP);
        const sent = await service.addWords('asks', pathId(call) as never, body.more, {
          requestId: requestIdOf(call),
          by: actorId(call),
        });
        return jsonResponse({ added: true, ...whom(sent) });
      }
      const { until, ...sent } = await service.answerAgenda(
        'asks',
        pathId(call) as never,
        body,
        { requestId: requestIdOf(call), by: actorId(call) },
        { inChat: inChat(call) },
      );
      return jsonResponse({ answered: true, ...(until === undefined ? {} : { until }), ...whom(sent) });
    }),
  } as const;
}

/**
 * The routes of {@link topicRoutes} cut in three: the ones of the topic object (`/v1/topics…`), which the Topics plugin declares and mounts, the two
 * that join items, which the Agenda plugin does, and the rest (the agenda's), which Asks still mounts. The handlers are the same ones; only who mounts
 * them differs.
 */
export function splitObjectRoutes<R extends { readonly [K in TopicRouteKey | ItemJoinRouteKey]: RouteHandler }>(
  all: R,
): {
  readonly topics: { readonly [K in TopicRouteKey]: RouteHandler };
  readonly itemJoins: { readonly [K in ItemJoinRouteKey]: RouteHandler };
  readonly rest: Omit<R, TopicRouteKey | ItemJoinRouteKey>;
} {
  const some = <K extends TopicRouteKey | ItemJoinRouteKey>(keys: readonly K[]) =>
    Object.fromEntries(keys.map(key => [key, all[key]])) as { readonly [each in K]: RouteHandler };
  const given: readonly string[] = [...TOPIC_ROUTE_KEYS, ...ITEM_JOIN_ROUTE_KEYS];
  const rest = Object.fromEntries(Object.entries(all).filter(([key]) => !given.includes(key))) as Omit<
    R,
    TopicRouteKey | ItemJoinRouteKey
  >;
  return { topics: some(TOPIC_ROUTE_KEYS), itemJoins: some(ITEM_JOIN_ROUTE_KEYS), rest };
}

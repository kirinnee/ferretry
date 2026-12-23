import {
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
  AgendaCreateSchema,
  type RequestMeta,
  AgendaReplaceSchema,
  AgendaReplyInputSchema,
  type ItemCreate,
  ItemCreateSchema,
  ItemReplaceSchema,
  NOT_NEEDED,
  TickInputSchema,
  eitherBody,
  AskIdSchema,
  AskRefusedError,
  ClosedCursorSchema,
  TopicCreateSchema,
  TopicReplaceSchema,
  TOPIC_OWNER_WRITE_HEADER,
  isOwner,
  requireOwner,
} from '../../../contract/v2/index.ts';
import { nearItem, nearSentence } from '../near.ts';
import type { TopicsService } from '../topics/service.ts';
import { parseBody } from './body.ts';
import { actorId, refusal, requestIdOf } from './ask-routes.ts';

type Call = CallContext;

const notThere = (): never => {
  throw new NoEffectError(404, 'not found', 'not-found');
};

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
  create: (caller: string, body: AgendaCreate, meta: RequestMeta) => Promise<object> = (caller, body, meta) =>
    service.createAgenda(caller, body, meta),
  /** The near check and the still-true check on a ferret's writes. On unless a rig that writes the same thing many times says `false`. */
  checks = true,
) {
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

  /**
   * An item written through the one door. A ferret's item is compared with its own open ones (an item) or topics (a `newTopic`), as `add` always was;
   * a repeat of a request that stopped between the topic and the item finds its own topic and finishes it, and when the repeat is a NEW request
   * (the CLI makes a fresh id each run) the refusal names that topic: `topic: A12` in the file puts the item on it.
   */
  const itemCreated = async (body: ItemCreate, by: string, requestId: string): Promise<object> => {
    const { item } = body;
    if (checks && !isOwner(by) && body.newItem === undefined) {
      const ask = item.about !== NOT_NEEDED ? item.about : item.need !== NOT_NEEDED ? item.need : item.title;
      if (item.newTopic !== undefined) {
        if (!(await service.madeItsTopic(by, requestId))) {
          const verdict = nearItem(
            { title: item.newTopic, ask, from: by, card: undefined },
            await service.nearTopics(by),
          );
          if (verdict !== undefined) {
            const empty = verdict.own && !(await service.hasAgendas(verdict.item.id));
            throw new AskRefusedError(
              empty
                ? `^${verdict.item.id} «${verdict.item.title}» is a topic you made with no item on it (a write that stopped half way?): put the item on it with \`topic: ${verdict.item.id}\` in your file instead of \`newTopic:\`.`
                : nearSentence(verdict, `^${verdict.item.id}`, 'fy', 'topic'),
              'invalid',
            );
          }
        }
      } else {
        const verdict = nearItem(
          { title: item.title, ask, from: by, card: item.topic },
          await service.nearOpen(by, 'agenda', item.topic),
        );
        if (verdict !== undefined)
          throw new AskRefusedError(nearSentence(verdict, `^${verdict.item.id}`, 'fy', 'agenda'), 'invalid');
      }
    }
    return await service.createItem('asks', body, { requestId, by });
  };

  return {
    'POST /v1/topics': guarded(async call => {
      const body = await parseBody(call.request, TopicCreateSchema);
      const by = actorId(call);
      // A ferret's topic that repeats one of its own open topics is refused with the command that rewrites it; `--new --reason` passes.
      // The owner and the plugins (which never come through this route) are not compared.
      if (checks && !isOwner(by) && body.newItem === undefined) {
        const verdict = nearItem(
          { title: body.topic.title, ask: body.topic.premise, from: by, card: undefined },
          await service.nearTopics(by),
        );
        if (verdict !== undefined)
          throw new AskRefusedError(nearSentence(verdict, `^${verdict.item.id}`, 'fy', 'topic'), 'invalid');
      }
      const { newItem: _newItem, ...create } = body;
      return jsonResponse(await service.createTopic('asks', create, { requestId: requestIdOf(call), by }));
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
    'GET /v1/topics/:id': guarded(async call => {
      const read = await service.readTopic(pathId(call) as never, { existing: existing(call) });
      return read === undefined ? notThere() : jsonResponse(read);
    }),
    'GET /v1/topics/:id/previous': guarded(async call => {
      const read = await service.previousTopic(pathId(call) as never);
      return read === undefined ? notThere() : jsonResponse(read);
    }),
    'PUT /v1/topics/:id': guarded(async call => {
      const body = await parseBody(call.request, TopicReplaceSchema);
      if (call.request.headers.get(TOPIC_OWNER_WRITE_HEADER) === '1')
        requireOwner(actorId(call), 'Topic autonomy and pinned suggestions');
      return jsonResponse(
        await service.replaceTopic('asks', pathId(call) as never, body, {
          requestId: requestIdOf(call),
          by: actorId(call),
        }),
      );
    }),
    'POST /v1/agendas': guarded(async call => {
      const either = await parseBody(call.request, eitherBody(AgendaCreateSchema, ItemCreateSchema));
      const by = actorId(call);
      if (either.door === 'item') return jsonResponse(await itemCreated(either.body, by, requestIdOf(call)));
      const body = either.body;
      if (checks && !isOwner(by) && body.newItem === undefined) {
        const verdict = nearItem(
          { title: body.agenda.title, ask: body.agenda.premise, from: by, card: body.agenda.topic },
          await service.nearOpen(by, 'agenda', body.agenda.topic),
        );
        if (verdict !== undefined)
          throw new AskRefusedError(nearSentence(verdict, `^${verdict.item.id}`, 'fy', 'agenda'), 'invalid');
      }
      const { newItem: _newItem, ...created } = body;
      return jsonResponse(await create('asks', created, { requestId: requestIdOf(call), by }));
    }),
    'GET /v1/agendas': guarded(async call => {
      const topic = queryValue(call.request, 'topic');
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
      const read = await service.readAgenda(pathId(call) as never, { existing: existing(call) });
      return read === undefined ? notThere() : jsonResponse(read);
    }),
    'GET /v1/agendas/:id/previous': guarded(async call => {
      const read = await service.previousAgenda(pathId(call) as never);
      return read === undefined ? notThere() : jsonResponse(read);
    }),
    'PUT /v1/agendas/:id': guarded(async call => {
      const either = await parseBody(call.request, eitherBody(AgendaReplaceSchema, ItemReplaceSchema));
      const meta = { requestId: requestIdOf(call), by: actorId(call) };
      if (either.door === 'item')
        return jsonResponse(
          await service.replaceItem('asks', pathId(call) as never, either.body, meta, {
            ferret: checks && !isOwner(meta.by),
          }),
        );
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
    'POST /v1/agendas/:id/answer': guarded(async call => {
      const body = await parseBody(call.request, AgendaReplyInputSchema);
      const { until } = await service.answerAgenda('asks', pathId(call) as never, body, {
        requestId: requestIdOf(call),
        by: actorId(call),
      });
      return jsonResponse({ answered: true, ...(until === undefined ? {} : { until }) });
    }),
  } as const;
}

import { ApiError, type RouteHandler, queryValue } from '@ferretry/kernel/contract';
import {
  AskIdTextSchema,
  type DecisionsResponse,
  type TopicMoveRequest,
  TopicMoveRequestSchema,
  type TopicMoveResponse,
  type TopicTreeResponse,
} from '../../contract/index.ts';
import type { BoardCaller } from '../lib/board/index.ts';
import { answer, boardCaller, parseBody, pathParameter } from './http.ts';

/** What the topic routes ask of the board: the topic's tree, a split's move, the ranked decisions. */
export interface TopicsSubsystem {
  tree(topic: string): Promise<TopicTreeResponse>;
  move(topic: string, request: TopicMoveRequest, caller: BoardCaller): Promise<TopicMoveResponse>;
  decisions(topic?: string): Promise<DecisionsResponse>;
}

type Call = Parameters<RouteHandler>[0];

/** The topic's ask id in the path (`A12`, or `^A12` as a person types it). */
const pathTopic = (call: Call): string => {
  const raw = pathParameter(call, 'ask', 'topic').replace(/^\^/u, '');
  const parsed = AskIdTextSchema.safeParse(raw.toUpperCase());
  if (!parsed.success) throw new ApiError(400, 'the topic in the path is not an ask id like A12', 'invalid');
  return parsed.data;
};

/**
 * The topic routes. `operator` and the `fleet` capability come from the manifest, as the board's own do; WHO may split is the service's
 * own decision (the owner, or the lead with the owner's yes), made from the server-derived caller.
 */
export function topicRoutes(topics: TopicsSubsystem): {
  readonly [Key in
    | 'GET /v1/board/topics/:ask'
    | 'POST /v1/board/topics/:ask/move'
    | 'GET /v1/board/work/decisions']: RouteHandler;
} {
  return {
    'GET /v1/board/topics/:ask': async call => await answer(async () => await topics.tree(pathTopic(call))),
    'POST /v1/board/topics/:ask/move': async call => {
      const caller = boardCaller(call);
      const topic = pathTopic(call);
      const request = await parseBody(call, TopicMoveRequestSchema);
      return await answer(async () => await topics.move(topic, request, caller));
    },
    'GET /v1/board/work/decisions': async call => {
      const raw = queryValue(call.request, 'topic');
      const named =
        raw === undefined || raw === '' ? undefined : AskIdTextSchema.safeParse(raw.replace(/^\^/u, '').toUpperCase());
      if (named !== undefined && !named.success)
        throw new ApiError(400, 'the topic is not an ask id like A12: ?topic=A12', 'invalid');
      return await answer(async () => await topics.decisions(named?.data));
    },
  };
}

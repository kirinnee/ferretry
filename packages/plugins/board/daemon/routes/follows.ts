import { ApiError, type RouteHandler } from '@ferretry/kernel/contract';
import {
  type Follow,
  type FollowRequest,
  FollowRequestSchema,
  type FollowsResponse,
  UnfollowRequestSchema,
} from '../../contract/index.ts';
import { answer, boardCaller, parseBody } from './http.ts';

/** What the routes ask of the look: who follows which pull request (`lib/pulls/looks.ts`). */
export interface FollowsSubsystem {
  follow(ferret: string, request: FollowRequest): Promise<readonly Follow[]>;
  unfollow(ferret: string, url: string): Promise<readonly Follow[]>;
  following(ferret: string): Promise<readonly Follow[]>;
}

/** Following is a ferret's own, for itself: what it follows is told to it. */
const itself = (call: Parameters<RouteHandler>[0]): string => {
  const caller = boardCaller(call);
  if (caller.kind !== 'ferret') throw new ApiError(400, 'only a ferret follows a pull request, for itself', 'invalid');
  return caller.ferret;
};

const wire = (follows: readonly Follow[]): FollowsResponse => ({
  follows: follows.map(({ url, on, at }) => ({ url, on, at })),
});

export function followRoutes(follows: FollowsSubsystem): {
  readonly [Key in 'GET /v1/board/follows' | 'POST /v1/board/follows' | 'POST /v1/board/follows/end']: RouteHandler;
} {
  return {
    'GET /v1/board/follows': async call => {
      const ferret = itself(call);
      return await answer(async () => wire(await follows.following(ferret)));
    },
    'POST /v1/board/follows': async call => {
      const ferret = itself(call);
      const request = await parseBody(call, FollowRequestSchema);
      return await answer(async () => wire(await follows.follow(ferret, request)));
    },
    'POST /v1/board/follows/end': async call => {
      const ferret = itself(call);
      const { url } = await parseBody(call, UnfollowRequestSchema);
      return await answer(async () => wire(await follows.unfollow(ferret, url)));
    },
  };
}

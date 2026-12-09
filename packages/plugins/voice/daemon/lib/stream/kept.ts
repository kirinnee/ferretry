import { ApiError, type RouteHandler } from '@ferretry/kernel/contract';

/**
 * KEPT WORDS (V-5): a turn cancelled because the phone went silent is kept for 10 minutes for this device and ferret, offered
 * back with Send / Drop, and never auto-sent. V-0 lays the seam only: nothing calls these, and the two routes the manifest
 * declares answer 501 until V-5 replaces this file's bodies.
 */

const NOT_BUILT = 'not built: V-5';

/** Keeps the words of a turn that could not be sent. */
export function keepTurn(_streamId: string, _turn: number, _words: string): never {
  throw new Error(NOT_BUILT);
}

/** Sends kept words under the turn's own send id, so a double tap is one message. */
export function sendKept(_turn: number): never {
  throw new Error(NOT_BUILT);
}

/** Forgets kept words. */
export function dropKept(_turn: number): never {
  throw new Error(NOT_BUILT);
}

const notBuilt: RouteHandler = () => {
  throw new ApiError(501, NOT_BUILT, 'not_built');
};

/** `POST /v1/voice/kept/:turn/send` and `…/drop`, declared by the manifest now so later PRs never edit it. */
export const keptRoutes = {
  'POST /v1/voice/kept/:turn/send': notBuilt,
  'POST /v1/voice/kept/:turn/drop': notBuilt,
} as const satisfies Record<string, RouteHandler>;

import { decodeParameter } from '@ferretry/kernel/contract';

/**
 * WHAT A DEVICE HELD TO TAGS REACHES (`DeviceHolderStanding.heldTo`). A list of what may, never of what may not: a route that
 * is not here is refused to it, a new one too, before the unlock, the grants and any handler.
 *
 * Two kinds. `open`: what a device needs to open this machine at all; it names no ferret and answers for the device itself.
 * `ferret`: one ferret, named by `:ferretId` in the path, and only one that carries a tag the device is held to.
 *
 * EVERY ARGUMENT IS NAMED. `path` and `query` list what else a call may carry and why it cannot point out of that ferret; the
 * door refuses a query word that is not listed, so an argument a handler learns later is shut until somebody reads it.
 *
 * WHAT IS LEFT OUT ON PURPOSE. A list and a live stream need a handler that leaves out what is not the device's; the ferret's
 * own record names its account, its folder and its helpers; its waiting messages are everybody's.
 */
export interface HeldRoute {
  readonly kind: 'open' | 'ferret';
  /** Path parameters besides `:ferretId`, each with why it stays inside the ferret. */
  readonly path?: Readonly<Record<string, string>>;
  /** Query words, each with why it stays inside the ferret. */
  readonly query?: Readonly<Record<string, string>>;
  /** What its handler takes of the body when a guest calls (`CallStanding.guest`); it refuses every other field itself. */
  readonly body?: Readonly<Record<string, string>>;
}

const OPEN: HeldRoute = { kind: 'open' };
const PLACE = 'a place in this ferret’s own log';
const COUNT = 'how many rows';

export const HELD_ROUTES: Readonly<Record<string, HeldRoute>> = {
  'GET /v1/health': OPEN,
  'GET /v1/security': OPEN,
  'GET /v1/passkeys': OPEN,
  'POST /v1/passkeys/options': OPEN,
  'POST /v1/passkeys': OPEN,
  'POST /v1/passkeys/failure': OPEN,
  'POST /v1/unlock/options': OPEN,
  'POST /v1/unlock': OPEN,
  'GET /v1/ferrets/:ferretId/conversation-rows': {
    kind: 'ferret',
    query: { before: PLACE, beforeId: PLACE, after: PLACE, afterId: PLACE, max: COUNT },
  },
  'GET /v1/ferrets/:ferretId/conversation-rows/:recordId': { kind: 'ferret', path: { recordId: PLACE } },
  'GET /v1/ferrets/:ferretId/conversation-around': {
    kind: 'ferret',
    query: { recordId: PLACE, identity: PLACE, offset: PLACE, before: COUNT, after: COUNT },
  },
  'GET /v1/ferrets/:ferretId/question': { kind: 'ferret' },
  'POST /v1/ferrets/:ferretId/send': {
    kind: 'ferret',
    body: { message: 'a guest’s words, framed as a guest’s', sendId: 'the key of this very message' },
  },
};

/** The table's row for a route, by its declared method and path. */
export function heldRoute(method: string, path: string): HeldRoute | undefined {
  const key = `${method} ${path}`;
  return Object.hasOwn(HELD_ROUTES, key) ? HELD_ROUTES[key] : undefined;
}

/** The ferret a call names, read from its own path against the route's (`:ferretId`), or nothing when it cannot be read. */
export function ferretInPath(template: string, path: string): string | undefined {
  const at = template.split('/').indexOf(':ferretId');
  const raw = at === -1 ? undefined : path.split('/')[at];
  const ferret = raw === undefined ? undefined : decodeParameter(raw);
  return ferret === '' ? undefined : ferret;
}

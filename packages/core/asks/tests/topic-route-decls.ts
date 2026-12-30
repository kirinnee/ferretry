import { ITEM_JOIN_ROUTE_KEYS, TOPIC_ROUTE_KEYS } from '../contract/v2/index.ts';
import { route } from '@ferretry/kernel/manifest';

/**
 * The routes of the topic object, and the two that join items, as the route-test harness declares them. The Topics and the Agenda plugin own the real
 * declarations (`plugins/topics/manifest.ts`, `plugins/agenda/manifest/actions`; a test of each pins them to the same keys); Asks' handlers answer them, so the harness that
 * dispatches to Asks' handlers needs the same descriptors beside Asks' own.
 */
export const topicRouteDecls = [...TOPIC_ROUTE_KEYS, ...ITEM_JOIN_ROUTE_KEYS].map(key =>
  route(key, {
    minimum: 'operator',
    caller: 'any',
    noStore: true,
    audit: { skip: 'a route-test stand-in for the real declaration' },
    guard: { none: 'a route-test stand-in for the real declaration' },
  }),
);

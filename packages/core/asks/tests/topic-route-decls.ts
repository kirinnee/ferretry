import { TOPIC_ROUTE_KEYS } from '../contract/v2/index.ts';
import { route } from '@ferretry/kernel/manifest';

/**
 * The five routes of the topic object as the route-test harness declares them. The Topics plugin owns the real declarations
 * (`plugins/topics/manifest.ts`, which its own test pins to the same keys); Asks' handlers answer them, so the harness that
 * dispatches to Asks' handlers needs the same descriptors beside Asks' own.
 */
export const topicRouteDecls = TOPIC_ROUTE_KEYS.map(key =>
  route(key, {
    minimum: 'operator',
    caller: 'any',
    noStore: true,
    audit: { skip: 'a route-test stand-in for the Topics plugin\u2019s declaration' },
    guard: { none: 'a route-test stand-in for the Topics plugin\u2019s declaration' },
  }),
);

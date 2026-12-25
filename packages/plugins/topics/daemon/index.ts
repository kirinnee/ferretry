import { NoEffectError } from '@ferretry/kernel/contract';
import { implementDaemon } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { topicsCompactionPart } from './launch-parts.ts';

/**
 * Topics' daemon half (step 2): the five `/v1/topics…` routes, mounted from the handlers Asks built over its one service (the stored
 * rows stay in Asks' file). An Asks that gave this plugin none (a build older than the port) mounts routes that answer 503, never a throw.
 */
const unavailable = async (): Promise<never> => {
  throw new NoEffectError(503, 'topics are not available on this build', 'unavailable');
};

export default implementDaemon(manifest, {
  build: ({ needs }) => {
    const handlers = needs.asks.topicRoutes;
    return {
      provides: { served: { served: true as const } },
      hooks: {
        'topics.live:topics': { live: true as const },
        'launch.parts': () => [{ id: 'topics-compaction', item: topicsCompactionPart }],
      },
      routes: {
        'POST /v1/topics': handlers?.['POST /v1/topics'] ?? unavailable,
        'GET /v1/topics': handlers?.['GET /v1/topics'] ?? unavailable,
        'GET /v1/topics/:id': handlers?.['GET /v1/topics/:id'] ?? unavailable,
        'GET /v1/topics/:id/previous': handlers?.['GET /v1/topics/:id/previous'] ?? unavailable,
        'PUT /v1/topics/:id': handlers?.['PUT /v1/topics/:id'] ?? unavailable,
      },
    };
  },
});

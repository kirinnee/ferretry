import { NoEffectError } from '@ferretry/kernel/contract';
import { implementDaemon } from '@ferretry/kernel/manifest';
import {
  modeOnFor,
  type ModesStateFile,
  modeSwitchRoutes,
  modeSwitchServiceFor,
  StateModeStore,
  TOPICS_SWITCH,
} from '@ferretry/plugin-conversation/contract';
import manifest from '../manifest.ts';
import { topicsCompactionPart } from './launch-parts.ts';

/**
 * Topics' daemon half (step 2): the five `/v1/topics…` routes, mounted from the handlers Asks built over its one service (the stored
 * rows stay in Asks' file). An Asks that gave this plugin none (a build older than the port) mounts routes that answer 503, never a throw.
 */
const unavailable = async (): Promise<never> => {
  throw new NoEffectError(503, 'topics are not available on this build', 'unavailable');
};

/** What a ferret reads when it presses Topics ON: off also shuts the right to merge, so turning it on is the owner's alone. */
const TOPICS_ON_IS_THE_OWNERS =
  'Topics holds back the right to merge, so only the owner turns it on: under Options, Topics.';

export default implementDaemon(manifest, {
  build: ({ needs, uses, kernel }) => {
    const handlers = needs.asks.topicRoutes;
    // Topics mode (per ferret): its own small file; a helper follows its lead; a switch that cannot be read counts as on.
    const store = new StateModeStore(kernel.state, manifest.data.state[0] as unknown as ModesStateFile);
    // A switch that cannot be read throws here: the readers of a right (merge, plan, "own") take that as off, the ones that make a topic take it as on.
    const topicsOn = modeOnFor(store, needs.ferrets, 'throw');
    const modes = modeSwitchServiceFor(
      { key: 'topics', name: 'Topics mode', lines: TOPICS_SWITCH },
      store,
      needs.ferrets,
      () => String(kernel.clock.now()),
      () => uses.conversation.current(),
      message => kernel.log.warn(message),
    );
    return {
      hooks: {
        'topics.live:topics': { live: true as const },
        // Asks asks at each topic a ferret makes whether its topics are on.
        'topics.modes:topics': { on: topicsOn },
        'ferret.changed': ({ ferret, change }: { readonly ferret: string; readonly change?: string }) => {
          if (change === 'removed')
            void store
              .forget(ferret)
              .catch(error => kernel.log.warn(`topics could not forget the switch of ${ferret}: ${String(error)}`));
        },
        'launch.parts': () => [{ id: 'topics-compaction', item: topicsCompactionPart }],
      },
      routes: {
        ...modeSwitchRoutes('topics', modes, needs.ferrets, undefined, TOPICS_ON_IS_THE_OWNERS),
        'POST /v1/topics': handlers?.['POST /v1/topics'] ?? unavailable,
        'GET /v1/topics': handlers?.['GET /v1/topics'] ?? unavailable,
        'GET /v1/topic-overview': handlers?.['GET /v1/topic-overview'] ?? unavailable,
        'GET /v1/topics/:id': handlers?.['GET /v1/topics/:id'] ?? unavailable,
        'GET /v1/topics/:id/previous': handlers?.['GET /v1/topics/:id/previous'] ?? unavailable,
        'PUT /v1/topics/:id': handlers?.['PUT /v1/topics/:id'] ?? unavailable,
        'POST /v1/topics/:id/close': handlers?.['POST /v1/topics/:id/close'] ?? unavailable,
        'POST /v1/topics/:id/open': handlers?.['POST /v1/topics/:id/open'] ?? unavailable,
        'POST /v1/topics/:id/merge': handlers?.['POST /v1/topics/:id/merge'] ?? unavailable,
        'POST /v1/topics/:id/unmerge': handlers?.['POST /v1/topics/:id/unmerge'] ?? unavailable,
        'POST /v1/topics/:id/delete': handlers?.['POST /v1/topics/:id/delete'] ?? unavailable,
        'GET /v1/tidy': handlers?.['GET /v1/tidy'] ?? unavailable,
      },
    };
  },
});

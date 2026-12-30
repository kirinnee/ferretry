import { instantFromEpochMs } from '@ferretry/std';
import { StateSetupAnswer, setupAnswerRoutes } from '../adapters/index.ts';
import { contributeRoutes } from '../lib/feature-routes.ts';
import type { WardenFeature } from './types.ts';

/**
 * Whether a PERSON answered the Warden's setup (`state/warden/setup-answer.json`, `contract/setup-answer.ts`): the one record that
 * tells a person's answer from the default's, read and written through two routes. It starts nothing and arms nothing.
 */
export default {
  id: 'setup-answer',
  register: ({ host, kernel }) => {
    const store = new StateSetupAnswer(kernel.state);
    contributeRoutes(
      host.routes,
      setupAnswerRoutes(store, () => instantFromEpochMs(kernel.clock.nowMs())),
    );
    return {};
  },
} satisfies WardenFeature;

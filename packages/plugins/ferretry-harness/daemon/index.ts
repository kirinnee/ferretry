import { ApiError } from '@ferretry/kernel/contract';
import { implementDaemon } from '@ferretry/kernel/manifest';
import type { FencedPath } from '@ferretry/kernel/contract';
import type { Harness, HarnessFacts } from '@ferretry/core-ferrets/contract';
import manifest from '../manifest.ts';
import {
  ACCEPTED_LOGINS,
  APP_CALL_ROUTE,
  APP_GET_ROUTE,
  HARNESS_KEYS,
  SUBSCRIPTION_REFUSAL,
} from '../contract/index.ts';

const NOT_BUILT = 'The Ferretry harness is not built yet.';

const FACTS: HarnessFacts = {
  displayName: 'Ferretry',
  instructionFile: 'AGENTS.md',
  skillsDir: 'skills',
  // MCP servers arrive on `session/new` over the ACP runner, never from a file.
  mcp: { format: 'json', file: 'mcp.json', acp: true },
  transcriptFormat: 'acp-v1',
  catalogHalf: 'ferretry',
};

/**
 * The day-1 stand-in for one harness key: declared, so the hook and the manifest agree, and honest — discovery says it is not
 * built, so nothing can start on it and no screen offers it. The daemon PR (G) replaces this whole file.
 */
const unbuilt = (key: string): Harness => {
  const refuse = async (): Promise<never> => {
    throw new Error(NOT_BUILT);
  };
  return {
    key,
    runner: 'acp',
    facts: FACTS,
    subscriptionRefusal: SUBSCRIPTION_REFUSAL,
    accepts: [...ACCEPTED_LOGINS],
    discover: async () => ({ found: false, reason: NOT_BUILT }),
    homeFor: async (): Promise<FencedPath> => await refuse(),
    prepareHome: refuse,
    start: refuse,
    resume: refuse,
    stop: async () => {},
    deliver: async (_ferret, _handle, message) => ({ status: 'refused', id: message.id, reason: NOT_BUILT }),
    transcript: {
      read: async () => [],
      find: async () => undefined,
      // biome-ignore lint/correctness/useYield: an unbuilt harness has no transcript to follow
      async *follow() {},
    },
    usage: { turns: async () => [] },
    conversations: { list: async () => [] },
  };
};

const unavailable = async (): Promise<never> => {
  throw new ApiError(503, NOT_BUILT, 'plugin_unavailable');
};

export default implementDaemon(manifest, {
  build() {
    return {
      routes: { [APP_GET_ROUTE]: unavailable, [APP_CALL_ROUTE]: unavailable },
      hooks: {
        'harnesses:ferretry-free': unbuilt(HARNESS_KEYS.free),
        'harnesses:ferretry-strict': unbuilt(HARNESS_KEYS.strict),
        // Nothing is refused until the daemon half (G) decides what a start needs.
        'start.decide': async () => ({ allow: true }),
      },
    };
  },
});

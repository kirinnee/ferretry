import { ApiError } from '@ferretry/kernel/contract';
import { implementDaemon } from '@ferretry/kernel/manifest';
import type { FencedPath, FerretId, KernelPorts } from '@ferretry/kernel/contract';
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
const unbuilt = (key: string, kernel: Pick<KernelPorts, 'roots'>): Harness => {
  const refuse = async (): Promise<never> => {
    throw new Error(NOT_BUILT);
  };
  /**
   * A home is still NAMED (never made) while nothing can start: Ferrets judges every harness's answer for every ferret
   * before any start, and fails closed on one that throws, so a throwing stand-in refused every start of every harness.
   * One folder per key (`<key>/<ferret>`), so the two keys never name one home for the same ferret.
   */
  const homeFor = async (ferret: FerretId): Promise<FencedPath> => {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(ferret))
      throw new Error('The Ferretry harness needs a plain ferret ID');
    const at = kernel.roots.root('agent-homes', { ferret, subfolder: `${key}/${ferret}` }).resolve('');
    if (!at.ok) throw new Error(NOT_BUILT);
    return at.value;
  };
  return {
    key,
    runner: 'acp',
    facts: FACTS,
    subscriptionRefusal: SUBSCRIPTION_REFUSAL,
    accepts: [...ACCEPTED_LOGINS],
    discover: async () => ({ found: false, reason: NOT_BUILT }),
    homeFor,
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
  build(ctx) {
    return {
      routes: { [APP_GET_ROUTE]: unavailable, [APP_CALL_ROUTE]: unavailable },
      hooks: {
        'harnesses:ferretry-free': unbuilt(HARNESS_KEYS.free, ctx.kernel),
        'harnesses:ferretry-strict': unbuilt(HARNESS_KEYS.strict, ctx.kernel),
        // Nothing is refused until the daemon half (G) decides what a start needs.
        'start.decide': async () => ({ allow: true }),
      },
    };
  },
});

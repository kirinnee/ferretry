import { resolve } from 'node:path';
import { milliseconds } from '@ferretry/std';
import { type FerretId, FerretWorkRules, type HandOver, type WorkRuleEvent } from '../../contract/index.ts';
import { isNewCommit } from '../adapters/git/new-commit.ts';
import { HOOK_ASK_LIMIT, HookSignalLimiter } from '../lib/hook-signal/limiter.ts';
import { wordOfRules } from '../lib/hook-signal/work-rule.ts';
import { hookAskRoutes } from '../lib/runtime/mounts/hook-ask.ts';
import { callerFerret } from './caller.ts';
import type { FerretsFeature } from './types.ts';

/**
 * The word of whoever keeps a ferret's work, asked when a message goes in and before a commit, a push or a pull request. One rule, and
 * every harness asks it: Claude and Codex by their own hooks over the route, a harness whose loop runs in the daemon by the port.
 */
export default {
  id: 'work-rule',
  register: f => {
    const limiter = new HookSignalLimiter(HOOK_ASK_LIMIT);
    const word = async (ferret: FerretId, event: WorkRuleEvent): Promise<string | undefined> =>
      await wordOfRules(
        {
          rules: () => f.hooks.contributions(FerretWorkRules).map(contribution => contribution.item),
          sleep: async ms => await f.kernel.clock.sleep(milliseconds(ms)),
          warn: sentence => f.log.warn(sentence),
        },
        ferret,
        event,
      );
    return {
      routes: hookAskRoutes({
        ferretOf: callerFerret,
        knows: ferret => f.registry.get(ferret) !== undefined,
        admit: ferret => limiter.admit(ferret, f.kernel.clock.nowMs()),
        word,
      }),
      port: {
        workRule: word,
        mayHandOver: async (ferret: FerretId, acts: readonly HandOver[]) => {
          const folder = f.registry.get(ferret)?.folder;
          for (const each of acts) {
            if (each.act !== 'commit') return await word(ferret, 'hand-over');
            if (each.unsure === true || folder === undefined) continue;
            if (await isNewCommit(f.kernel.spawn, resolve(folder, each.folder ?? '.')))
              return await word(ferret, 'hand-over');
          }
          return undefined;
        },
      },
    };
  },
} satisfies FerretsFeature;

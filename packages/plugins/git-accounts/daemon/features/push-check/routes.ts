import { ferretOf } from '@ferretry/core-gate/contract';
import { type CallContext, jsonResponse } from '@ferretry/kernel/contract';
import { serveEndpoints } from '@ferretry/kernel/manifest';
import { GIT_ACCOUNT_CAPS, GitSshEndpoints } from '../../../contract/index.ts';
import { actorOf } from '../../routes.ts';
import type { GitSshCheck } from './check.ts';
import type { PushedRef } from './passes.ts';

/** The longest refusal the helper takes from each of its two questions (`GitSshAnswerSchema`, `GitSshAskAnswerSchema`). */
const LONGEST = { check: 1000, ask: 2000 } as const;

export function gitSshRoutes(check: GitSshCheck) {
  /** Told of a refusal the owner may lift: their yes leaves a pass, for only the ferret can push from its own folder. */
  const mayBeLet =
    (call: CallContext, longest: number, argv: readonly string[], change?: PushedRef) =>
    (act: string, know?: string): void => {
      const ferret = ferretOf(call);
      if (ferret === undefined) return;
      call.wouldPass?.({
        act,
        words: ['The ferret runs the same command again, and it goes through once.', know].filter(Boolean).join(' '),
        capability: GIT_ACCOUNT_CAPS.letThrough,
        longest,
        run: async yes => {
          await check.letThrough(ferret, argv, actorOf(yes), change);
          return jsonResponse({ told: 'Run the same command again within 10 minutes: it goes through once.' });
        },
      });
    };
  return serveEndpoints(GitSshEndpoints, {
    pushed: async ({ call, body }) => await check.pushed(ferretOf(call), body),
    check: async ({ call, body }) => await check.check(ferretOf(call), body, mayBeLet(call, LONGEST.check, body.argv)),
    ask: async ({ call, body }) =>
      await check.ask(
        ferretOf(call),
        body,
        actorOf(call),
        mayBeLet(call, LONGEST.ask, body.argv, { ref: body.ref, from: body.from, to: body.to }),
      ),
  });
}

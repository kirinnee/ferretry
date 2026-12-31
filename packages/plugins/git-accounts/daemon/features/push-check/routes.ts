import { ferretOf } from '@ferretry/core-gate/contract';
import type { CallContext } from '@ferretry/kernel/contract';
import { serveEndpoints } from '@ferretry/kernel/manifest';
import { GitSshEndpoints } from '../../../contract/index.ts';
import { actorOf } from '../../routes.ts';
import type { GitSshCheck } from './check.ts';
import type { PushedRef } from './passes.ts';

/** Told of a refusal the owner may lift: their yes leaves a pass, for only the ferret can push from its own folder. */
const wouldPass =
  (call: CallContext, argv: readonly string[], change?: PushedRef) =>
  (act: string): void => {
    const ferret = ferretOf(call);
    if (ferret === undefined) return;
    call.wouldPass?.({
      act,
      words: 'The ferret runs the same command again, and it goes through once.',
      instead: {
        method: 'POST',
        path: '/v1/git-accounts/ssh/let',
        body: { ferret, argv, ...(change === undefined ? {} : { change }) },
      },
    });
  };

export function gitSshRoutes(check: GitSshCheck) {
  return serveEndpoints(GitSshEndpoints, {
    pushed: async ({ call, body }) => await check.pushed(ferretOf(call), body),
    check: async ({ call, body }) => await check.check(ferretOf(call), body, wouldPass(call, body.argv)),
    ask: async ({ call, body }) =>
      await check.ask(
        ferretOf(call),
        body,
        actorOf(call),
        wouldPass(call, body.argv, { ref: body.ref, from: body.from, to: body.to }),
      ),
    let: async ({ body }) => {
      check.letThrough(body.ferret, body.argv, body.change);
      return { told: 'Run the same command again within 10 minutes: it goes through once.' };
    },
  });
}

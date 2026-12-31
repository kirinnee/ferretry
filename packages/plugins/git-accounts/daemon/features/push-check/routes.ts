import { ferretOf } from '@ferretry/core-gate/contract';
import type { CallContext } from '@ferretry/kernel/contract';
import { serveEndpoints } from '@ferretry/kernel/manifest';
import { GitSshEndpoints } from '../../../contract/index.ts';
import { actorOf } from '../../routes.ts';
import type { GitSshCheck } from './check.ts';

/** Told of a refusal the owner may lift: their yes leaves a pass, for only the ferret can push from its own folder. */
const wouldPass =
  (call: CallContext, argv: readonly string[]) =>
  (act: string): void => {
    const ferret = ferretOf(call);
    if (ferret === undefined) return;
    call.wouldPass?.({
      act,
      words: 'The ferret runs the same command again, and it goes through once.',
      instead: { method: 'POST', path: '/v1/git-accounts/ssh/let', body: { ferret, argv } },
    });
  };

export function gitSshRoutes(check: GitSshCheck) {
  return serveEndpoints(GitSshEndpoints, {
    pushed: async ({ call, body }) => await check.pushed(ferretOf(call), body),
    check: async ({ call, body }) => await check.check(ferretOf(call), body, wouldPass(call, body.argv)),
    ask: async ({ call, body }) => await check.ask(ferretOf(call), body, actorOf(call), wouldPass(call, body.argv)),
    let: async ({ body }) => {
      check.letThrough(body.ferret, body.argv);
      return { told: 'Run the same command again within 10 minutes: it goes through once.' };
    },
  });
}

import { ferretOf } from '@ferretry/core-gate/contract';
import { serveEndpoints } from '@ferretry/kernel/manifest';
import { GitSshEndpoints } from '../../../contract/index.ts';
import { actorOf } from '../../routes.ts';
import type { GitSshCheck } from './check.ts';

export function gitSshRoutes(check: GitSshCheck) {
  return serveEndpoints(GitSshEndpoints, {
    pushed: async ({ call, body }) => await check.pushed(ferretOf(call), body),
    check: async ({ call, body }) => await check.check(ferretOf(call), body),
    ask: async ({ call, body }) => await check.ask(ferretOf(call), body, actorOf(call)),
  });
}

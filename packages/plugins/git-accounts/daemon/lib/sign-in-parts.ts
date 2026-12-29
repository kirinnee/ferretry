/** The parts that sign an account in and keep it signed in: the device flow, the renewal of a key that ends, and the clock's `after` the looks use. */
import type { Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { GitAccountsConfig } from '../../contract/index.ts';
import { forgeFor } from '../forges/index.ts';
import type { AccountBook } from './accounts.ts';
import { DeviceFlows } from './device-flow.ts';
import type { GithubHttp } from './github-http.ts';
import { TokenRenewal } from './token-renewal.ts';

export function signInParts(deps: {
  readonly http: GithubHttp;
  readonly book: AccountBook;
  readonly clock: Pick<Clock, 'nowMs' | 'after'>;
  readonly settings: () => GitAccountsConfig;
}) {
  const { http, book, clock, settings } = deps;
  const clientId = (provider: Parameters<typeof forgeFor>[0]): string => forgeFor(provider).clientId(settings());
  const nowMs = (): number => clock.nowMs();
  const after = (ms: number, fn: () => void): (() => void) => clock.after(milliseconds(ms), fn);
  return {
    flows: new DeviceFlows({ http, book, clientId, nowMs, after }),
    renewal: new TokenRenewal({ http, book, clientId, nowMs }),
    after,
  };
}

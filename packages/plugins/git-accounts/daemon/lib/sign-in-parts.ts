/** The parts that sign an account in and keep it signed in: the device flow, the renewal of a key that ends, and the clock's `after` the looks use. */
import type { Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { GitAccountsConfig } from '../../contract/index.ts';
import { forgeFor } from '../forges/index.ts';
import type { AccountBook } from './accounts.ts';
import { DeviceFlows } from './device-flow.ts';
import type { GithubHttp } from './github-http.ts';
import { TokenRenewal } from './token-renewal.ts';

/** How long a stop waits for a renewal that is on its way. */
const RENEWAL_STOP_WAIT_MS = 5000;

export function signInParts(deps: {
  readonly http: GithubHttp;
  readonly book: AccountBook;
  readonly kernel: {
    readonly clock: Pick<Clock, 'nowMs' | 'after'>;
    readonly lifecycle: { onStop(fn: () => void | Promise<void>): void };
  };
  readonly settings: () => GitAccountsConfig;
}) {
  const { http, book, kernel, settings } = deps;
  const { clock } = kernel;
  const clientId = (provider: Parameters<typeof forgeFor>[0]): string => forgeFor(provider).clientId(settings());
  const nowMs = (): number => clock.nowMs();
  const after = (ms: number, fn: () => void): (() => void) => clock.after(milliseconds(ms), fn);
  const renewal = new TokenRenewal({ http, book, clientId, nowMs });
  // An ordinary stop (every update is one) waits a few seconds for a renewal on its way, so the new pair is written and not lost.
  kernel.lifecycle.onStop(() => renewal.quiet(RENEWAL_STOP_WAIT_MS, after));
  return { flows: new DeviceFlows({ http, book, clientId, nowMs, after }), renewal, after };
}

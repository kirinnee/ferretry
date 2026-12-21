import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { AsksSignIn, StateSignInAsks } from '../../adapters/sign-in-asks.ts';
import { SignInAsks } from '../../lib/sign-in-asks/service.ts';

export interface SignInAsksDeps {
  readonly kernel: Pick<KernelPorts, 'clock' | 'state' | 'log'>;
  readonly asks: () => Pick<AsksApiV2, 'raise' | 'close' | 'find'> | undefined;
  /** The server as a person names it. */
  readonly nameOf: (server: string) => string;
}

export interface SignInAsksFeature {
  /** A launch left the server out because no token is held. Returns at once; never throws. */
  leftOut(server: string): void;
  /** The provider refused renewal. Acknowledges only a durable episode; failure keeps the OAuth outbox pending. */
  refused(server: string): Promise<void>;
  /** A sign-in finished: durably queue withdrawal before acknowledging the OAuth outbox. */
  signedIn(server: string): Promise<void>;
  retry(): Promise<void>;
}

/**
 * The "Sign in again" request, wired to the daemon: a launch or a refused renewal calls in and goes on (a request is never waited on, so a
 * start is never blocked by it).
 */
export function signInAsksFeature(deps: SignInAsksDeps): SignInAsksFeature {
  const adapter = new AsksSignIn(deps.asks);
  const ledger = new StateSignInAsks(deps.kernel.state);
  const service = new SignInAsks({
    now: () => deps.kernel.clock.nowMs(),
    read: () => ledger.read(),
    write: file => ledger.write(file),
    raise: request => adapter.raise(request),
    close: (id, note) => adapter.close(id, note),
    recover: key => adapter.recover(key),
    nameOf: deps.nameOf,
  });
  const say = (what: string): void => deps.kernel.log.warn(`the sign-in request could not be ${what}`);
  return {
    leftOut: server => void service.needed(server, 'no-token').catch(() => say('raised')),
    refused: async server => {
      if ((await service.needed(server, 'refused')) === 'unknown') throw new Error('sign-in ledger unavailable');
    },
    signedIn: server => service.signedIn(server),
    retry: async () => await service.retry().catch(() => say('withdrawn')),
  };
}

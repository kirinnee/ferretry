import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { AsksSignIn, StateSignInAsks } from '../../adapters/sign-in-asks.ts';
import { SignInAsks, type SignInNeed } from '../../lib/sign-in-asks/service.ts';

export interface SignInAsksDeps {
  readonly kernel: Pick<KernelPorts, 'state' | 'log'>;
  readonly asks: () => Pick<AsksApiV2, 'raise' | 'close' | 'find' | 'show'> | undefined;
  readonly desired: () => Promise<readonly SignInNeed[]>;
  readonly nameOf: (server: string) => string;
}

export interface SignInAsksFeature {
  /** Signals only: state is re-read by the debounced reconciler. None waits on Asks. */
  leftOut(server: string): void;
  refused(server: string): void;
  signedIn(server: string): void;
  retry(): Promise<void>;
}

export function signInAsksFeature(deps: SignInAsksDeps): SignInAsksFeature {
  const adapter = new AsksSignIn(deps.asks);
  const state = new StateSignInAsks(deps.kernel.state);
  const service = new SignInAsks({
    desired: deps.desired,
    read: () => state.read(),
    write: file => state.write(file),
    raise: request => adapter.raise(request),
    close: (id, note) => adapter.close(id, note),
    open: () => adapter.open(),
    recover: key => adapter.recover(key),
    nameOf: deps.nameOf,
  });
  const retry = async (): Promise<void> =>
    await service
      .reconcile()
      .catch(() => deps.kernel.log.warn('The sign-in requests could not be reconciled; they will be retried.'));
  let scheduled = false;
  const trigger = (): void => {
    if (scheduled) return;
    scheduled = true;
    void Promise.resolve().then(() => {
      scheduled = false;
      void retry();
    });
  };
  return { leftOut: trigger, refused: trigger, signedIn: trigger, retry };
}

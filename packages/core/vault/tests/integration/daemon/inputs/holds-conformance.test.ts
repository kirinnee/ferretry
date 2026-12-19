import type { TargetRef } from '@ferretry/kernel/contract';
import { type HoldsSubject, inputHoldsConformance } from '../../../../contract/testing/index.ts';
import { InputHoldsOverService } from '../../../../daemon/adapters/inputs/holds.ts';
import { SESSION } from '../../../unit/daemon/inputs/support.ts';

const keyOf = (target: TargetRef): string => `${target.kind}\u0000${target.key}`;

/**
 * The shipped holds over a stand-in for the input service: a target is put in each state the way the service would
 * report it, and the SAME conformance the fake passes is asked of the shipped adapter, so the two cannot drift. The
 * shipped holds take no quarantine and no page hold (no lock after an answer), so only the card rows apply to them.
 */
function shipped(): HoldsSubject {
  const pending = new Map<string, { readonly codeOnly: boolean }>();
  const service = {
    openSessions: () => [SESSION],
    // A card of one-time codes does not keep a ferret off the target when it is only typing (I32).
    pendingOn: (_session: string, target: TargetRef, options?: { readonly typing?: boolean }) => {
      const card = pending.get(keyOf(target));
      return card === undefined || (card.codeOnly && options?.typing === true) ? undefined : 'card-1';
    },
  };
  return {
    holds: new InputHoldsOverService(service as never),
    pendingCard: (target, options) => pending.set(keyOf(target), { codeOnly: options.codeOnly }),
  };
}

inputHoldsConformance('InputHoldsOverService', shipped);

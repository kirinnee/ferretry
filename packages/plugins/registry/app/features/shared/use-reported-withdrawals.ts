/**
 * Hands each machine this browser is paired with the publisher's signed list as it was just read, so the machine can mark
 * what the publisher withdrew (and park a withdrawn code plugin). The machine checks the signature itself; this only carries
 * the list. This is the open card's quick path: the app also does it on its own, with no card open (`lib/withdrawals.ts`),
 * and a list a machine could not take waits in the same durable queue and is tried again.
 */
import { useEffect } from 'react';
import type { SignedRegistryManifest } from '../../../contract/wire/index.ts';
import { sharedDelivery } from '../../lib/withdrawals.ts';
import type { RegistryClientFactory } from '../registries/registries-api.ts';
import { reportWithdrawals } from '../registries/registry-pulls-api.ts';
import type { InstallMachine } from './shared-item-sheet.tsx';
import type { WithdrawalDelivery } from './withdrawal-delivery.ts';

export function useReportedWithdrawals(
  lists: readonly SignedRegistryManifest[],
  machines: readonly InstallMachine[],
  createClient: RegistryClientFactory,
  onChanged: () => void,
  delivery: WithdrawalDelivery = sharedDelivery(),
): void {
  // biome-ignore lint/correctness/useExhaustiveDependencies: `onChanged` is a callback; only a new list or machine asks again
  useEffect(() => {
    if (lists.length === 0 || machines.length === 0) return;
    let live = true;
    void delivery
      .deliver(
        lists,
        machines.map(machine => ({
          machine: machine.connection.daemonId,
          send: async signed => await reportWithdrawals(await createClient(machine.connection), signed),
        })),
      )
      .then(({ answers }) => {
        if (live && answers.some(answer => answer.withdrawn.length > 0 || answer.parked > 0)) onChanged();
      })
      // A machine that answers in a shape this app does not know says nothing: reporting is best effort.
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [lists, machines, createClient, delivery]);
}

/**
 * Hands each machine this browser is paired with the publisher's signed list as it was just read, so the machine can mark
 * what the publisher withdrew (and park a withdrawn code plugin). The machine checks the signature itself; this only carries
 * the list. Best effort: a machine that cannot be reached, or does not know the registry, simply says nothing.
 */
import { useEffect } from 'react';
import type { SignedRegistryManifest } from '../../../contract/wire/index.ts';
import type { RegistryClientFactory } from '../registries/registries-api.ts';
import { reportWithdrawals } from '../registries/registry-pulls-api.ts';
import type { InstallMachine } from './shared-item-sheet.tsx';

export function useReportedWithdrawals(
  lists: readonly SignedRegistryManifest[],
  machines: readonly InstallMachine[],
  createClient: RegistryClientFactory,
  onChanged: () => void,
): void {
  // biome-ignore lint/correctness/useExhaustiveDependencies: `onChanged` is a callback; only a new list or machine asks again
  useEffect(() => {
    if (lists.length === 0 || machines.length === 0) return;
    let live = true;
    void Promise.all(
      machines.flatMap(machine =>
        lists.map(async signed => {
          try {
            return await reportWithdrawals(await createClient(machine.connection), signed);
          } catch {
            return undefined;
          }
        }),
      ),
    )
      .then(answers => {
        if (live && answers.some(answer => answer !== undefined && (answer.withdrawn.length > 0 || answer.parked > 0)))
          onChanged();
      })
      // A machine that answers in a shape this app does not know says nothing: reporting is best effort.
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [lists, machines, createClient]);
}

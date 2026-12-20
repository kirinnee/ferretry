import { err, type Result } from '@ferretry/std';
import type { FerretId, FormKey, FormKeyOnly, HarnessKeyOnlyFailure, RunnerHandle } from '../../../contract/index.ts';
import type { HarnessFacadeDeps } from './harness-facade.ts';
import { FORM_KEYS } from '../../../contract/index.ts';
import type { ConfirmationQueue } from './confirmation-queue.ts';

/** The deadline is Ferrets' own, including for a callback that never settles. */
const CONFIRM_MS = 2_000;

export async function formKeyOnly(
  { registry, ports, serial }: HarnessFacadeDeps & { readonly serial: ConfirmationQueue },
  ferret: FerretId,
  key: FormKey,
  only: FormKeyOnly,
  written: (write: () => Promise<void>) => Promise<Result<void, HarnessKeyOnlyFailure>>,
): Promise<Result<void, HarnessKeyOnlyFailure>> {
  return await serial.run(ferret, async () => {
    if (!FORM_KEYS.includes(key))
      return err({ refused: 'confirmation_declined', reason: 'this call needs one supported form key' });
    const live = () => {
      const record = registry.get(ferret);
      return record !== undefined && record.state !== 'stopped' && record.handle === only.launch;
    };
    if (!live()) return err({ refused: 'launch_changed', reason: 'this ferret is no longer in that live launch' });
    const runner = ports.runner(ferret);
    const press = runner?.formKey?.bind(runner);
    const after = ports.after;
    if (press === undefined || after === undefined) return err({ refused: 'plugin_unavailable' });
    let cancel = () => {};
    const late = new Promise<false>(resolve => {
      cancel = after(CONFIRM_MS, () => resolve(false));
    });
    let confirmed = false;
    try {
      confirmed =
        (await Promise.race([
          serial.confirm(ferret, async () => (await only.confirm()) === true).catch(() => false),
          late,
        ])) === true;
    } finally {
      cancel();
    }
    if (!confirmed)
      return err({ refused: 'confirmation_declined', reason: 'the key was called off when it was checked again' });
    if (!live()) return err({ refused: 'launch_changed', reason: 'this ferret is no longer in that live launch' });
    // No await between the caller's final confirmation and invoking this ONE guarded runner key.
    return await written(() => press(only.launch as RunnerHandle, key, ferret));
  });
}

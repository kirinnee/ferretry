import { err, type Result } from '@ferretry/std';
import type { FerretId, FormKey, FormKeyOnly, HarnessKeyOnlyFailure, RunnerHandle } from '../../../contract/index.ts';
import type { HarnessFacadeDeps } from './harness-facade.ts';
import { FORM_KEYS } from '../../../contract/index.ts';
import type { ConfirmationQueue } from './confirmation-queue.ts';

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
      return (
        typeof only.launch === 'string' &&
        only.launch !== '' &&
        record !== undefined &&
        record.state !== 'stopped' &&
        record.handle === only.launch
      );
    };
    if (!live()) return err({ refused: 'launch_changed', reason: 'this ferret is no longer in that live launch' });
    const runner = ports.runner(ferret);
    const press = runner?.formKey?.bind(runner);
    const after = ports.after;
    if (press === undefined || after === undefined) return err({ refused: 'plugin_unavailable' });
    const confirmed = await serial.checked(ferret, only.confirm, after);
    if (!confirmed)
      return err({ refused: 'confirmation_declined', reason: 'the key was called off when it was checked again' });
    if (!live()) return err({ refused: 'launch_changed', reason: 'this ferret is no longer in that live launch' });
    // No await between the caller's final confirmation and invoking this ONE guarded runner key.
    return await written(() => press(only.launch as RunnerHandle, key, ferret));
  });
}

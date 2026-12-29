import { err, type Result } from '@ferretry/std';
import {
  FORM_KEYS,
  type FerretId,
  type FormKey,
  type FormKeyOnly,
  type HarnessKeyOnlyFailure,
  type RunnerHandle,
} from '../../../contract/index.ts';
import type { HarnessFacadeDeps } from './harness-facade.ts';

/** One key uses the same exclusive lane and bounded confirmation pattern as conditional stop. */
export interface FormKeyGuard {
  exclusive<T>(ferret: FerretId, work: () => Promise<T>): Promise<T>;
  withinDeadline<T>(answer: Promise<T>, late: T): Promise<T>;
  monotonicMs(): number;
}

async function confirmed(confirm: () => Promise<boolean>): Promise<boolean> {
  try {
    return (await confirm()) === true;
  } catch {
    return false;
  }
}

export async function formKeyOnly(
  { registry, ports }: Pick<HarnessFacadeDeps, 'registry' | 'ports'>,
  guard: FormKeyGuard,
  ferret: FerretId,
  key: FormKey,
  only: FormKeyOnly,
  written: (write: () => Promise<void>) => Promise<Result<void, HarnessKeyOnlyFailure>>,
): Promise<Result<void, HarnessKeyOnlyFailure>> {
  // The caller may retain and mutate its object while this request waits for the lane.
  const { launch, confirm, refuseOverPrompt, last } = only;
  return await guard.exclusive(ferret, async () => {
    if (!FORM_KEYS.includes(key) || typeof confirm !== 'function')
      return err({
        refused: 'confirmation_declined',
        reason: 'this call needs one supported form key and confirmation',
      });
    const live = () => {
      const row = registry.get(ferret);
      return (
        typeof launch === 'string' &&
        launch !== '' &&
        row !== undefined &&
        row.state !== 'stopped' &&
        row.handle === launch
      );
    };
    if (!live()) return err({ refused: 'launch_changed', reason: 'this ferret is no longer in that live launch' });
    const runner = ports.runner(ferret);
    const press = runner?.formKey?.bind(runner);
    if (press === undefined || ports.after === undefined) return err({ refused: 'plugin_unavailable' });
    const began = guard.monotonicMs();
    const answer = await guard.withinDeadline(confirmed(confirm), false);
    const elapsed = guard.monotonicMs() - began;
    // Timer delivery itself can be late. A yes is valid only before the monotonic deadline too.
    if (!answer || !Number.isFinite(began) || !Number.isFinite(elapsed) || elapsed < 0 || elapsed >= 2_000)
      return err({ refused: 'confirmation_declined', reason: 'the key was called off when it was checked again' });
    if (!live()) return err({ refused: 'launch_changed', reason: 'this ferret is no longer in that live launch' });
    // The runner is handed the caller's synchronous last look, to run right before it sends (after its own reads).
    const options = {
      ...(refuseOverPrompt === true ? { refuseOverPrompt } : {}),
      ...(typeof last === 'function' ? { last } : {}),
    };
    return await written(() =>
      refuseOverPrompt === true || typeof last === 'function'
        ? press(launch as RunnerHandle, key, ferret, options)
        : press(launch as RunnerHandle, key, ferret),
    );
  });
}

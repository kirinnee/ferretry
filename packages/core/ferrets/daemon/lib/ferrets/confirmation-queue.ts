import { AsyncLocalStorage } from 'node:async_hooks';
import { ApiError } from '@ferretry/kernel/contract';
import type { SerialExecutor } from '../ports.ts';

/** A confirmation may read the pane, but cannot enqueue mutations on any ferret whose queue it holds. */
export class ConfirmationQueue {
  private readonly confirming = new AsyncLocalStorage<ReadonlySet<string>>();

  constructor(private readonly serial: Pick<SerialExecutor, 'run'>) {}

  async run<T>(key: string, work: () => Promise<T>): Promise<T> {
    if (this.confirming.getStore()?.has(key))
      throw new ApiError(409, 'a launch confirmation cannot mutate the same ferret', 'form_key_reentry');
    return await this.serial.run(key, work);
  }

  confirm<T>(key: string, work: () => Promise<T>): Promise<T> {
    return this.confirming.run(new Set([...(this.confirming.getStore() ?? []), key]), work);
  }

  /** Keys and replacements share the same fixed deadline and re-entry context. Late answers are dropped. */
  async checked(
    key: string,
    confirm: () => Promise<boolean>,
    after: (ms: number, fire: () => void) => () => void,
  ): Promise<boolean> {
    let cancel = () => {};
    const late = new Promise<false>(resolve => {
      cancel = after(2_000, () => resolve(false));
    });
    try {
      return (
        (await Promise.race([this.confirm(key, async () => (await confirm()) === true).catch(() => false), late])) ===
        true
      );
    } finally {
      cancel();
    }
  }
}

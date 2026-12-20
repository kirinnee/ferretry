import { AsyncLocalStorage } from 'node:async_hooks';
import { ApiError } from '@ferretry/kernel/contract';
import type { SerialExecutor } from '../ports.ts';

/** A confirmation may read the pane, but cannot enqueue mutations on any ferret whose queue it holds. */
export class ConfirmationQueue {
  private readonly confirming = new AsyncLocalStorage<ReadonlySet<string>>();

  constructor(private readonly serial: Pick<SerialExecutor, 'run'>) {}

  async run<T>(key: string, work: () => Promise<T>): Promise<T> {
    if (this.confirming.getStore()?.has(key))
      throw new ApiError(409, 'a key confirmation cannot mutate the same ferret', 'form_key_reentry');
    return await this.serial.run(key, work);
  }

  confirm<T>(key: string, work: () => Promise<T>): Promise<T> {
    return this.confirming.run(new Set([...(this.confirming.getStore() ?? []), key]), work);
  }
}

import type { Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';

/** A private launch/process observation gets one second; failure or lateness supplies no fact. */
export async function attemptRead<T>(
  read: () => Promise<T | undefined>,
  clock: Pick<Clock, 'after'>,
): Promise<T | undefined> {
  return await new Promise(resolve => {
    let done = false;
    let cancel: (() => void) | undefined;
    const finish = (value: T | undefined): void => {
      if (done) return;
      done = true;
      cancel?.();
      resolve(value);
    };
    try {
      cancel = clock.after(milliseconds(1000), () => finish(undefined));
      if (done) {
        cancel();
        return;
      }
      void Promise.resolve()
        .then(read)
        .then(finish, () => finish(undefined));
    } catch {
      finish(undefined);
    }
  });
}

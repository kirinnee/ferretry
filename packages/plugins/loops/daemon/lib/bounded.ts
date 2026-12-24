/**
 * A call to another plugin (or to a slow reader) must never end a look for ever. `bounded` gives up after `ms` the way a throw would:
 * the caller reads "no answer" for THAT call only. The work itself is not cancelled; its late result is dropped.
 */
export type After = (ms: number, fire: () => void) => () => void;

export function bounded<T>(after: After, ms: number, what: string, work: () => Promise<T>): Promise<T> {
  let cancel = () => {};
  const late = new Promise<never>((_resolve, reject) => {
    cancel = after(ms, () => reject(new Error(`${what} did not answer within ${String(ms / 1000)} seconds`)));
  });
  return Promise.race([work(), late]).finally(() => cancel());
}

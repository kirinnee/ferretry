/** Waits for non-child refresh I/O only while its deadline allows it. Late I/O cannot advance to a spawn. */
export async function refreshStep<T>(signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
  signal?.throwIfAborted();
  if (signal === undefined) return await work();
  let aborted: () => void = () => undefined;
  const stopped = new Promise<never>((_, reject) => {
    aborted = () => reject(new Error('the renewal deadline passed'));
    signal.addEventListener('abort', aborted, { once: true });
  });
  try {
    return await Promise.race([work(), stopped]);
  } finally {
    signal.removeEventListener('abort', aborted);
  }
}

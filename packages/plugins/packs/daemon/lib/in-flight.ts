/**
 * ONE READ FOR EVERYONE WHO ASKS WHILE IT RUNS. Two viewers of one pack (or one viewer whose refresh overlapped the last) share
 * the read already under way instead of starting a second; the entry is gone the moment it settles, so nothing is kept and the
 * next ask reads fresh. A rejection reaches every sharer, and does not stay.
 */
export function shareInFlight<T>(): (key: string, run: () => Promise<T>) => Promise<T> {
  const running = new Map<string, Promise<T>>();
  return (key, run) => {
    const shared = running.get(key);
    if (shared !== undefined) return shared;
    const started = run().finally(() => {
      running.delete(key);
    });
    running.set(key, started);
    return started;
  };
}

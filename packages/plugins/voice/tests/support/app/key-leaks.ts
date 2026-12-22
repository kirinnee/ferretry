/**
 * Where a raw provider key could leak in a page: both Web Storage stores and the console. `watchKeyLeaks` listens until `stop()`,
 * and `found()` names every place that holds the key (an empty list is the promise the key rows make).
 */
const METHODS = ['debug', 'error', 'info', 'log', 'warn'] as const;

export const watchKeyLeaks = (key: string) => {
  const lines: string[] = [];
  const originals = METHODS.map(method => [method, console[method]] as const);
  for (const [method] of originals)
    console[method] = (...args: unknown[]) => {
      lines.push(args.map(arg => (typeof arg === 'string' ? arg : Bun.inspect(arg))).join(' '));
    };
  const storeHolds = (store: Storage): boolean =>
    Array.from({ length: store.length }, (_, index) => store.key(index) ?? '').some(
      name => name.includes(key) || (store.getItem(name) ?? '').includes(key),
    );
  return {
    found: (): string[] => [
      ...(storeHolds(localStorage) ? ['localStorage'] : []),
      ...(storeHolds(sessionStorage) ? ['sessionStorage'] : []),
      ...(lines.some(line => line.includes(key)) ? ['console'] : []),
    ],
    stop: (): void => {
      for (const [method, original] of originals) console[method] = original;
    },
  };
};

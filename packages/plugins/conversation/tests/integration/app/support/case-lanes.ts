/**
 * AT MOST `count` PAGES OPEN AT ONCE across the tests of one file that run concurrently (`it.concurrent`). Every case of a visual
 * file opens its own browser context, so the cases do not share a page; this only keeps a file from opening twenty at the same
 * moment. `await lane()` before the context is made; call the function it returns once the context is closed.
 */
export const caseLanes = (count: number): (() => Promise<() => void>) => {
  let busy = 0;
  const waiting: (() => void)[] = [];
  return async () => {
    while (busy >= count) await new Promise<void>(wake => waiting.push(wake));
    busy += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      busy -= 1;
      waiting.shift()?.();
    };
  };
};

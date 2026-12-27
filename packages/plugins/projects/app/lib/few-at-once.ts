/**
 * A QUEUE THAT RUNS A FEW AT ONCE, in the order they were asked. A project of 50 repositories asks for 50 worktree lists in the same
 * breath; all of them in flight at once stand in front of every other read of the page (the ferrets list, the files), which then waits
 * for the whole herd. With a few at a time the others get in between, and what is on screen first is read first.
 */
export type FewAtOnce = <T>(work: () => Promise<T>) => Promise<T>;

export const fewAtOnce = (limit: number): FewAtOnce => {
  let running = 0;
  const waiting: (() => void)[] = [];
  const done = (): void => {
    running -= 1;
    waiting.shift()?.();
  };
  return <T>(work: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const start = (): void => {
        running += 1;
        let started: Promise<T>;
        try {
          started = work();
        } catch (cause) {
          done();
          reject(cause);
          return;
        }
        started.then(resolve, reject).finally(done);
      };
      if (running < limit) start();
      else waiting.push(start);
    });
};

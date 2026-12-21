/**
 * Collection of old trash runs after `fy rm` has answered, one collector per work folder at a time. No journal, timer or
 * setting: the next `fy rm` goes on where the disk stands. A stop of the daemon waits for the running ones, which end
 * between two entries; a failure here never reaches the caller of `fy rm`.
 */
export interface TrashCollection {
  /** Runs `collect` unless this folder already has a collector; `done` always runs after it, or at once when refused. */
  start(folder: string, collect: () => Promise<void>, done: () => Promise<void>): void;
  /** Settles when every running collector has ended. */
  idle(): Promise<void>;
}

export function trashCollection(): TrashCollection {
  const running = new Map<string, Promise<void>>();
  return {
    start(folder, collect, done) {
      const quietly = async (work: () => Promise<void>) => {
        try {
          await work();
        } catch {
          /* The adapter records what it skipped; nothing here reaches fy rm. */
        }
      };
      if (running.has(folder)) {
        void quietly(done);
        return;
      }
      const run = (async () => {
        await quietly(collect);
        await quietly(done);
        running.delete(folder);
      })();
      running.set(folder, run);
    },
    async idle() {
      await Promise.all(running.values());
    },
  };
}

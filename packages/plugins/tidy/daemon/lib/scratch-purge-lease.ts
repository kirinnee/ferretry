/** Keep the native descriptor walk open while yielding the daemon's existing folder lease. */
export async function removeInFolderLease(ports: {
  readonly withLease: (run: () => Promise<void>) => Promise<void>;
  readonly prove: () => Promise<void>;
  readonly remove: (beforeDelete: () => Promise<void>) => Promise<unknown>;
  readonly cooperate: () => Promise<void>;
  readonly monotonicMs: () => number;
}): Promise<void> {
  let removal: Promise<void> | undefined;
  let done = false,
    failed = false,
    failure: unknown;
  let entries = 0,
    since = 0;
  let signalPause!: () => void;
  let waking: { resolve: () => void; reject: (error: unknown) => void } | undefined;
  const beforeDelete = async () => {
    if (entries >= 256 || ports.monotonicMs() - since >= 250) {
      await new Promise<void>((resolve, reject) => {
        waking = { resolve, reject };
        signalPause();
      });
    }
    entries += 1;
  };
  try {
    while (!done) {
      await ports.withLease(async () => {
        await ports.prove();
        entries = 0;
        since = ports.monotonicMs();
        const paused = new Promise<void>(resolve => {
          signalPause = resolve;
        });
        if (removal === undefined) {
          removal = Promise.resolve()
            .then(async () => {
              await ports.remove(beforeDelete);
            })
            .then(
              () => {
                done = true;
              },
              error => {
                done = true;
                failed = true;
                failure = error;
              },
            );
        } else {
          const resume = waking;
          waking = undefined;
          resume?.resolve();
        }
        await Promise.race([removal, paused]);
        if (failed) throw failure;
      });
      if (!done) await ports.cooperate();
    }
  } catch (error) {
    // A refusal after reacquisition must also release the native descriptors waiting in beforeDelete.
    waking?.reject(error);
    await removal;
    throw error;
  }
}

import type { Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { RemoteProcess } from '@ferretry/plugin-remotes/contract';
import { BrowserControlError } from './control/index.ts';

/** Daemon-only retirement. The worker holds no policy or acknowledgment state between launches. */
export class RemoteLaunches {
  constructor(private readonly clock: Pick<Clock, 'after'>) {}

  private async confirmRetirement(process: RemoteProcess): Promise<void> {
    let cancel = () => {};
    const deadline = new Promise<never>((_resolve, reject) => {
      cancel = this.clock.after(milliseconds(12_000), () =>
        reject(
          new BrowserControlError(
            'launch_failed',
            'The previous worker browser has not confirmed exit. No replacement was started; try again after it stops.',
          ),
        ),
      );
    });
    try {
      await Promise.race([process.ended, deadline]);
    } finally {
      cancel();
    }
    // Link loss is not exit. Replacement admission is then the WORKER's live-process check, shared across links.
  }
  private revision = 0;
  private readonly running = new Map<string, { process: RemoteProcess; inherited: boolean }>();
  private readonly starts = new Map<string, Promise<unknown>>();

  changed(): void {
    ++this.revision;
    for (const { process, inherited } of this.running.values()) if (inherited) process.close();
  }

  async run<T>(
    identity: string,
    work: (ticket: {
      inherit(): void;
      valid(): boolean;
      track(process: RemoteProcess): void;
      record(process: RemoteProcess): Promise<void>;
    }) => Promise<T>,
  ): Promise<T> {
    const before = this.starts.get(identity) ?? Promise.resolve();
    const start = before
      .catch(() => undefined)
      .then(async () => {
        const previous = this.running.get(identity);
        if (previous !== undefined) {
          previous.process.close();
          await this.confirmRetirement(previous.process);
        }
        const revision = this.revision;
        let inherited = false;
        const valid = (): boolean => !inherited || revision === this.revision;
        const track = (process: RemoteProcess): void => {
          const entry = { process, inherited };
          this.running.set(identity, entry);
          void process.ended.then(end => {
            if (end.linkLost !== true && this.running.get(identity) === entry) this.running.delete(identity);
          });
        };
        return await work({
          inherit: () => {
            inherited = true;
          },
          valid,
          track,
          record: async process => {
            track(process);
            if (!valid()) {
              process.close();
              await this.confirmRetirement(process);
              throw new BrowserControlError(
                'launch_failed',
                'The machine proxy changed during this launch; start the browser again.',
              );
            }
          },
        });
      });
    this.starts.set(identity, start);
    try {
      return await start;
    } finally {
      if (this.starts.get(identity) === start) this.starts.delete(identity);
    }
  }
}

import type { RemoteProcess } from '@ferretry/plugin-remotes/contract';
import { BrowserControlError } from './control/index.ts';

/** Daemon-only retirement. The worker holds no policy or acknowledgment state between launches. */
export class RemoteLaunches {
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
          await previous.process.ended;
        }
        const revision = this.revision;
        let inherited = false;
        const valid = (): boolean => !inherited || revision === this.revision;
        const track = (process: RemoteProcess): void => {
          const entry = { process, inherited };
          this.running.set(identity, entry);
          void process.ended.then(() => {
            if (this.running.get(identity) === entry) this.running.delete(identity);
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
              await process.ended;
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

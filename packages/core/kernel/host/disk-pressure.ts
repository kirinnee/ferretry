import type { HostFactsPort } from '../contract/ports/host-facts.ts';
import type { DiskSpace } from '../contract/ports/loop.ts';
import { usableDiskSpace } from './lib/disk-start-hold.ts';

/** The host supplies both numbers from one filesystem snapshot; an incomplete or contradictory pair has no opinion. */
export async function readDiskSpace(
  facts: Pick<HostFactsPort, 'diskSpace'>,
  home: string,
): Promise<DiskSpace | undefined> {
  try {
    const space = await facts.diskSpace(home);
    return usableDiskSpace(space) ? space : undefined;
  } catch {
    return undefined;
  }
}

/** At most one asynchronous disk read; a hung/late response cannot keep fleet starts held on stale evidence. */
export class MachineDiskReading {
  private reading: { readonly value: DiskSpace | undefined; readonly at: number } | undefined;
  private busy = false;
  private stopped = false;

  constructor(
    private readonly read: () => Promise<DiskSpace | undefined>,
    private readonly nowMs: () => number,
  ) {}

  sample(): DiskSpace | undefined {
    const now = this.nowMs();
    if (!this.busy && !this.stopped) {
      this.busy = true;
      void Promise.resolve()
        .then(this.read)
        .catch(() => undefined)
        .then(value => {
          if (!this.stopped) this.reading = { value, at: now };
          this.busy = false;
        });
    }
    const age = this.reading === undefined ? Number.NaN : now - this.reading.at;
    return age >= 0 && age <= 5_000 ? this.reading?.value : undefined;
  }

  stop(): void {
    this.stopped = true;
    this.reading = undefined;
  }
}

/** How long a disk reading may be handed out: after this a hung or failing read is "not known", never the old number. */
const DISK_SPACE_FRESH_MS = 120_000;
/** A new read is started no sooner than this after the last one began. */
const DISK_SPACE_EVERY_MS = 5_000;

/**
 * The state disk as bytes for `machineHealth`: at most one read at a time and its last good value, handed out only while it is
 * under {@link DISK_SPACE_FRESH_MS} old. Asking never waits for the disk: a hung read leaves the value to age out into "not known".
 */
export class MachineSpaceReading {
  private reading: { readonly space: DiskSpace; readonly at: number } | undefined;
  private startedAt = Number.NEGATIVE_INFINITY;
  private busy = false;
  private stopped = false;

  constructor(
    private readonly read: () => Promise<DiskSpace | undefined>,
    private readonly nowMs: () => number,
  ) {}

  current(): DiskSpace | undefined {
    const now = this.nowMs();
    if (!this.busy && !this.stopped && now - this.startedAt >= DISK_SPACE_EVERY_MS) {
      this.busy = true;
      this.startedAt = now;
      void Promise.resolve()
        .then(this.read)
        .catch(() => undefined)
        .then(space => {
          if (!this.stopped && usableDiskSpace(space)) this.reading = { space, at: this.nowMs() };
          this.busy = false;
        });
    }
    const age = this.reading === undefined ? Number.NaN : now - this.reading.at;
    return age >= 0 && age <= DISK_SPACE_FRESH_MS ? this.reading?.space : undefined;
  }

  stop(): void {
    this.stopped = true;
    this.reading = undefined;
  }
}

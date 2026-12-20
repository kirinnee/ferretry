import type { HostFactsPort } from '../contract/ports/host-facts.ts';

/** The real host's existing facts port supplies both numbers; an incomplete or contradictory pair has no opinion. */
export async function diskFreeFraction(
  facts: Pick<HostFactsPort, 'diskFreeBytes' | 'diskTotalBytes'>,
  home: string,
): Promise<number | undefined> {
  try {
    const [free, total] = await Promise.all([facts.diskFreeBytes(home), facts.diskTotalBytes(home)]);
    if (
      free === undefined ||
      total === undefined ||
      !Number.isFinite(free) ||
      !Number.isFinite(total) ||
      total <= 0 ||
      free < 0 ||
      free > total
    )
      return undefined;
    return free / total;
  } catch {
    return undefined;
  }
}

/** At most one asynchronous disk read; a hung/late response cannot keep fleet starts held on stale evidence. */
export class MachineDiskReading {
  private reading: { readonly value: number | undefined; readonly at: number } | undefined;
  private busy = false;
  private stopped = false;

  constructor(
    private readonly read: () => Promise<number | undefined>,
    private readonly nowMs: () => number,
  ) {}

  sample(): number | undefined {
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

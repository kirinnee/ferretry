import type { StatePort } from '@ferretry/kernel/contract';
import { type Outage, WARDEN_OUTAGES, WARDEN_PICKUPS } from '../../contract/outages.ts';
import { OUTAGES_KEPT } from '../lib/outage.ts';

/** Network history or pickup's own cut copies, selected by file: atomic read-modify-write, newest {@link OUTAGES_KEPT}. */
export class StateOutageStore {
  constructor(
    private readonly state: StatePort,
    private readonly file: typeof WARDEN_OUTAGES | typeof WARDEN_PICKUPS = WARDEN_OUTAGES,
  ) {}

  async read(): Promise<readonly Outage[]> {
    const read = await this.state.read(this.file);
    if (!read.ok) throw new Error('the outage ledger could not be read');
    return read.value?.outages ?? [];
  }

  /** `change` runs inside the file's own serialization chain on what is stored NOW; answering the array it was given writes nothing. */
  async update(change: (outages: readonly Outage[]) => readonly Outage[]): Promise<readonly Outage[]> {
    const saved = await this.state.update(this.file, current => {
      if (current === undefined) {
        const first = change([]);
        return { format: 1 as const, outages: first.slice(-OUTAGES_KEPT) };
      }
      const next = change(current.outages);
      return next === current.outages ? current : { format: 1 as const, outages: next.slice(-OUTAGES_KEPT) };
    });
    if (!saved.ok) throw new Error('the outage ledger could not be written');
    return saved.value.outages;
  }
}

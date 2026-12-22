import type { StatePort } from '@ferretry/kernel/contract';
import { type Outage, WARDEN_OUTAGES } from '../../contract/outages.ts';
import { OUTAGES_KEPT } from '../lib/outage.ts';

/** The outages Warden keeps (`state/warden/outages.json`): read whole, changed only by one atomic read-modify-write, newest {@link OUTAGES_KEPT}. */
export class StateOutageStore {
  constructor(private readonly state: StatePort) {}

  async read(): Promise<readonly Outage[]> {
    const read = await this.state.read(WARDEN_OUTAGES);
    if (!read.ok) throw new Error('the outage ledger could not be read');
    return read.value?.outages ?? [];
  }

  /** `change` runs inside the file's own serialization chain on what is stored NOW; answering the array it was given writes nothing. */
  async update(change: (outages: readonly Outage[]) => readonly Outage[]): Promise<readonly Outage[]> {
    const saved = await this.state.update(WARDEN_OUTAGES, current => {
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

import type { StatePort } from '@ferretry/kernel/contract';
import { type Outage, WARDEN_OUTAGES } from '../../contract/outages.ts';
import { OUTAGES_KEPT } from '../lib/outage.ts';

/** The outages Warden keeps (`state/warden/outages.json`): read whole, written whole, newest {@link OUTAGES_KEPT}. */
export class StateOutageStore {
  constructor(private readonly state: StatePort) {}

  async read(): Promise<readonly Outage[]> {
    const read = await this.state.read(WARDEN_OUTAGES);
    if (!read.ok) throw new Error('the outage ledger could not be read');
    return read.value?.outages ?? [];
  }

  async write(outages: readonly Outage[]): Promise<void> {
    const saved = await this.state.update(WARDEN_OUTAGES, () => ({
      format: 1 as const,
      outages: outages.slice(-OUTAGES_KEPT),
    }));
    if (!saved.ok) throw new Error('the outage ledger could not be written');
  }
}

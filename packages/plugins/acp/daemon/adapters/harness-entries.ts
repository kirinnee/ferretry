import type { StatePort } from '@ferretry/kernel/contract';
import { LaunchRefusal } from '@ferretry/core-ferrets/contract';
import { createHash } from 'node:crypto';
import { ACP_HARNESS_ENTRIES, type AcpInstalledHarness } from '../../contract/harness-directory.ts';
import type { ApprovedAcpEntries } from '../lib/harness-directory.ts';

/** The owning registry installer is the only writer. No read error becomes an empty approved directory. */
export class HarnessEntries implements ApprovedAcpEntries {
  #entries: readonly AcpInstalledHarness[] = [];
  constructor(private readonly state: StatePort) {}

  async hydrate(approved: (row: AcpInstalledHarness) => boolean = () => true): Promise<void> {
    const result = await this.state.read(ACP_HARNESS_ENTRIES);
    if (!result.ok) throw new LaunchRefusal('The installed ACP harness directory could not be read');
    this.#entries = (result.value?.entries ?? []).filter(approved);
  }
  entries(): readonly AcpInstalledHarness[] {
    return this.#entries;
  }
  async read(key: string): Promise<AcpInstalledHarness | undefined> {
    const result = await this.state.read(ACP_HARNESS_ENTRIES);
    if (!result.ok) throw new LaunchRefusal('The installed ACP harness directory could not be read');
    return result.value?.entries.find(row => row.entry.key === key);
  }
  fingerprint(row: AcpInstalledHarness | undefined): string {
    return createHash('sha256')
      .update(JSON.stringify(row ?? null))
      .digest('hex');
  }
  async replace(key: string, expected: string, next: AcpInstalledHarness | undefined): Promise<void> {
    const result = await this.state.update(ACP_HARNESS_ENTRIES, current => {
      const entries = current?.entries ?? [];
      const row = entries.find(item => item.entry.key === key);
      if (this.fingerprint(row) !== expected)
        throw new LaunchRefusal('The installed ACP harness changed; review it again');
      return { entries: [...entries.filter(item => item.entry.key !== key), ...(next === undefined ? [] : [next])] };
    });
    if (!result.ok) throw new LaunchRefusal('The installed ACP harness directory could not be written');
    this.#entries = result.value.entries;
  }
}

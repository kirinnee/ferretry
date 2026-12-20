import type { StatePort } from '@ferretry/kernel/contract';
import { HostsFile, type HostsFileValue } from '../../../contract/index.ts';
import type { HostList, HostStore } from '../../lib/hosts/registry.ts';

/**
 * The paired hosts in `state/gate/hosts.json` (`0600`), through the kernel's state port. A file that cannot be read is an
 * error, not an empty list: an empty registry would refuse every host, but a damaged one must never be written over.
 */
export class StateHostStore implements HostStore {
  constructor(private readonly state: StatePort) {}

  async read(): Promise<HostList> {
    const read = await this.state.read(HostsFile);
    if (!read.ok) throw new Error(read.error.sentence);
    return { hosts: read.value?.hosts ?? [], revoked: read.value?.revoked ?? [] };
  }

  async write({ hosts, revoked }: HostList): Promise<void> {
    // With nothing revoked the file is as it was before the list existed.
    const value: HostsFileValue = { hosts: [...hosts], ...(revoked.length === 0 ? {} : { revoked: [...revoked] }) };
    await this.state.write(HostsFile, value);
  }
}

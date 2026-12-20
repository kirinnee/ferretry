import type { StatePort } from '@ferretry/kernel/contract';
import { HostsFile, type HostsFileValue, type LinkedHost } from '../../../contract/index.ts';
import type { HostStore } from '../../lib/hosts/registry.ts';

/**
 * The paired hosts in `state/gate/hosts.json` (`0600`), through the kernel's state port. A file that cannot be read is an
 * error, not an empty list: an empty registry would refuse every host, but a damaged one must never be written over.
 */
export class StateHostStore implements HostStore {
  constructor(private readonly state: StatePort) {}

  async read(): Promise<readonly LinkedHost[] | undefined> {
    const read = await this.state.read(HostsFile);
    if (!read.ok) throw new Error(read.error.sentence);
    return read.value?.hosts;
  }

  async write(hosts: readonly LinkedHost[]): Promise<void> {
    const value: HostsFileValue = { hosts: [...hosts] };
    await this.state.write(HostsFile, value);
  }
}

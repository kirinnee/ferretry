import type { StatePort } from '@ferretry/kernel/contract';
import { PLUGIN_HOLDS } from '../../contract/state.ts';
import type { PluginHolds } from '../lib/registry/ports.ts';

/** The plugins parked on purpose, kept in the daemon's own state. An unreadable record is an error, never "none held". */
export class StatePluginHolds implements PluginHolds {
  constructor(private readonly state: StatePort) {}
  async all(): Promise<Readonly<Record<string, string>>> {
    const read = await this.state.read(PLUGIN_HOLDS);
    if (!read.ok) throw new Error(`Plugin holds could not be read: ${read.error.sentence}`);
    return read.value ?? {};
  }
  async set(id: string, reason: string): Promise<void> {
    const written = await this.state.update(PLUGIN_HOLDS, current => ({ ...current, [id]: reason }));
    if (!written.ok) throw new Error(`Plugin holds could not be written: ${written.error.sentence}`);
  }
  async delete(id: string): Promise<void> {
    const written = await this.state.update(PLUGIN_HOLDS, current => {
      const { [id]: _released, ...rest } = current ?? {};
      return rest;
    });
    if (!written.ok) throw new Error(`Plugin holds could not be removed: ${written.error.sentence}`);
  }
}

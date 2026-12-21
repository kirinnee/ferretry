import type { StatePort } from '@ferretry/kernel/contract';
import { PLUGIN_REGISTRY_ORIGINS, type RegistryPluginOrigin } from '../../contract/state.ts';
import type { PluginOrigins } from '../lib/registry/ports.ts';

/** An unreadable origin record fails closed instead of making downloads look locally authored. */
export class StatePluginOrigins implements PluginOrigins {
  constructor(private readonly state: StatePort) {}
  async all(): Promise<Readonly<Record<string, RegistryPluginOrigin>>> {
    const read = await this.state.read(PLUGIN_REGISTRY_ORIGINS);
    if (!read.ok) throw new Error(`Plugin origins could not be read: ${read.error.sentence}`);
    return read.value ?? {};
  }
  async set(origin: RegistryPluginOrigin): Promise<void> {
    const written = await this.state.update(PLUGIN_REGISTRY_ORIGINS, current => ({ ...current, [origin.id]: origin }));
    if (!written.ok) throw new Error(`Plugin origins could not be written: ${written.error.sentence}`);
  }
  async delete(id: string): Promise<void> {
    const written = await this.state.update(PLUGIN_REGISTRY_ORIGINS, current => {
      const { [id]: _removed, ...rest } = current ?? {};
      return rest;
    });
    if (!written.ok) throw new Error(`Plugin origins could not be removed: ${written.error.sentence}`);
  }
}

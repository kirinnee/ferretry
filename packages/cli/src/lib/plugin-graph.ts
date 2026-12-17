/** Who needs whom, read from the manifests' `needs` and `uses` tokens (§2.4). The one reading is the kernel's (`plugin-switch.ts`). */
import { buildPluginGraph as buildGraph, type PluginGraph } from '@ferretry/kernel/contract';
import type { CommandRegistry } from './registry.ts';

export type { PluginGraph };

export function buildPluginGraph(registry: CommandRegistry): PluginGraph {
  return buildGraph(registry.plugins.map(plugin => ({ ...plugin.manifest, id: plugin.id })));
}

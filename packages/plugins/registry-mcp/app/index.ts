import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { createMcpRegistryPanel } from './views/mcp-registry-row.tsx';

/** The MCP Registry's app half: its row in "Add a registry" (the `registry.add-list` slot Registries offers). */
export default implementApp(manifest, {
  build: ({ client }) => ({ panels: { 'mcp-registry': createMcpRegistryPanel(client) } }),
});

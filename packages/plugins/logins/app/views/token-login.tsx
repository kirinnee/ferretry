import type { PluginClient } from '@ferretry/kernel/manifest';

/**
 * The 1-year token login's panels (P2 fills this file; `app/index.ts` spreads its answer into the panels). Today it
 * registers nothing visible.
 */
export function tokenLoginPanels(_client: PluginClient): Readonly<Record<never, never>> {
  return {};
}

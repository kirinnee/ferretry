/** The `onboarding.step` panel of the "Your MCP servers" page, made for one machine's client (drawn by the setup flow). */
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { type ReactNode, useMemo } from 'react';
import type { McpCall } from './mcp-model.ts';
import { McpPage } from './mcp-page.tsx';

export function createMcpPanel(client: PluginClient) {
  return function McpPanel({ step }: PanelProps): ReactNode {
    const call = useMemo<McpCall>(
      () => async (route, init) => await client.call<unknown>(route, { ...init, quiet: true }),
      [],
    );
    return step === undefined ? null : <McpPage step={step} call={call} />;
  };
}

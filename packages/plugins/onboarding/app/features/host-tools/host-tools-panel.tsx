/** The `onboarding.step` panel of the "Tools on this machine" page, made for one machine's client (drawn by the setup flow). */
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { type ReactNode, useMemo } from 'react';
import { HOST_TOOLS_ROUTE, HostToolsViewSchema } from '../../../contract/index.ts';
import { HostToolsPage } from './host-tools-page.tsx';

export function createHostToolsPanel(client: PluginClient) {
  return function HostToolsPanel({ step }: PanelProps): ReactNode {
    const read = useMemo(
      () => async () => HostToolsViewSchema.parse(await client.call(HOST_TOOLS_ROUTE, { quiet: true })),
      [],
    );
    return step === undefined ? null : <HostToolsPage step={step} read={read} />;
  };
}

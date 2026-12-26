/**
 * The `onboarding.step` panel of the tools page and the Settings › Tools tab, made for one machine's client. Both draw the SAME list
 * (`ToolsList`): the first-run page with the step host, the tab without one.
 */
import { endpointsClient, type PanelProps, type PluginClient, type SettingsProps } from '@ferretry/kernel/manifest';
import { type ReactNode, useCallback, useMemo } from 'react';
import { OnboardingEndpoints, type ToolId } from '../../../contract/index.ts';
import { ToolsList } from './tools-list.tsx';

/** The two calls the list makes: read the machine and the job, and press. */
function useToolsApi(client: PluginClient) {
  const api = useMemo(() => endpointsClient(OnboardingEndpoints, client), [client]);
  const read = useCallback(async () => await api.tools({ quiet: true }), [api]);
  const install = useCallback(
    async (ids: readonly ToolId[], password?: string) =>
      await api.toolsInstall({ body: { tools: [...ids], ...(password === undefined ? {} : { password }) } }),
    [api],
  );
  return { read, install };
}

export function createHostToolsPanel(client: PluginClient) {
  return function HostToolsPanel({ step }: PanelProps): ReactNode {
    const { read, install } = useToolsApi(client);
    return step === undefined ? null : <ToolsList step={step} read={read} install={install} />;
  };
}

export function createToolsTab(client: PluginClient) {
  return function ToolsTab(_props: SettingsProps): ReactNode {
    const { read, install } = useToolsApi(client);
    return (
      <section className="min-w-0" data-onboarding-tools-tab="">
        <ToolsList read={read} install={install} />
      </section>
    );
  };
}

/**
 * The `onboarding.step` panel of the tools page and the Settings › Tools tab, made for one machine's client. Both draw the SAME list
 * (`ToolsList`): the first-run page with the step host, the tab without one.
 */
import { daemonOfClient } from '@ferretry/app';
import { endpointsClient, type PanelProps, type PluginClient, type SettingsProps } from '@ferretry/kernel/manifest';
import { type ReactNode, useCallback, useMemo, useState } from 'react';
import { OnboardingEndpoints, type ToolId, type ToolWay } from '../../../contract/index.ts';
import type { Harness } from '../agents/agents-model.ts';
import { AiToolsSection } from './ai-tools.tsx';
import { ToolsList } from './tools-list.tsx';

/** The two calls the list makes: read the machine and the job, and press. */
export function useToolsApi(client: PluginClient) {
  const api = useMemo(() => endpointsClient(OnboardingEndpoints, client), [client]);
  const read = useCallback(async () => await api.tools({ quiet: true }), [api]);
  const install = useCallback(
    async (ids: readonly ToolId[], password?: string, way?: ToolWay, step?: 'nix') =>
      await api.toolsInstall({
        body: {
          tools: [...ids],
          ...(password === undefined ? {} : { password }),
          ...(way === undefined ? {} : { way }),
          ...(step === undefined ? {} : { step }),
        },
      }),
    [api],
  );
  /** The registry's harnesses with their install facts (`GET /v1/onboarding` `harnesses`), read quietly: a page, not a person, asked. */
  const readHarnesses = useCallback(
    async (): Promise<readonly Harness[]> => (await api.view({ quiet: true })).harnesses ?? [],
    [api],
  );
  return { read, install, readHarnesses };
}

export function createHostToolsPanel(client: PluginClient) {
  return function HostToolsPanel({ step }: PanelProps): ReactNode {
    const { read, install } = useToolsApi(client);
    return step === undefined ? null : <ToolsList step={step} read={read} install={install} />;
  };
}

export function createToolsTab(client: PluginClient) {
  return function ToolsTab(_props: SettingsProps): ReactNode {
    const { read, install, readHarnesses } = useToolsApi(client);
    // "Check again" of the computer's tools reads the AI tools again too: one button, both lists.
    const [looks, setLooks] = useState(0);
    const recheck = useCallback(() => setLooks(count => count + 1), []);
    return (
      <section className="flex min-w-0 flex-col gap-6" data-onboarding-tools-tab="">
        <ToolsList read={read} install={install} onRecheck={recheck} />
        <AiToolsSection daemon={daemonOfClient(client)} read={readHarnesses} looks={looks} />
      </section>
    );
  };
}

/** The `onboarding.step` panel of the "Tools on this machine" page, made for one machine's client (drawn by the setup flow). */
import { endpointsClient, type PanelProps, type PluginClient } from '@ferretry/kernel/manifest';
import { type ReactNode, useMemo } from 'react';
import { OnboardingEndpoints } from '../../../contract/index.ts';
import { HostToolsPage } from './host-tools-page.tsx';

export function createHostToolsPanel(client: PluginClient) {
  return function HostToolsPanel({ step }: PanelProps): ReactNode {
    const read = useMemo(
      () => async () => await endpointsClient(OnboardingEndpoints, client).hostTools({ quiet: true }),
      [],
    );
    return step === undefined ? null : <HostToolsPage step={step} read={read} />;
  };
}

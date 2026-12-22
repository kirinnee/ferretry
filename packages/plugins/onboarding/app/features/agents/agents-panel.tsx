/** The `onboarding.step` panel of the "Which AI tools" page, made for one machine's client (drawn by the setup flow). */
import { endpointsClient, type PanelProps, type PluginClient } from '@ferretry/kernel/manifest';
import { ToolInstallProgressSchema, ToolInstallResultSchema } from '@ferretry/plugin-runtimes/contract';
import { type ReactNode, useCallback, useMemo } from 'react';
import { useScanAhead, readSetupScanAhead } from '../setup-flow/machine-scan.ts';
import { OnboardingEndpoints } from '../../../contract/index.ts';
import { type Harness, type Provider, PresetCatalogSchema, hostToolsOf, providersOf } from './agents-model.ts';
import { AgentsPage, type InstallTarget } from './agents-page.tsx';
import { InstallFailure, installFailureSentence } from './install-failure.ts';

/** The providers this machine's catalog offers (`GET /v1/logins/presets`), read quietly: a page, not a person, asked. */
const readProviders =
  (client: PluginClient) =>
  async (installed: readonly Harness[]): Promise<readonly Provider[]> =>
    providersOf(PresetCatalogSchema.parse(await client.call('GET /v1/logins/presets', { quiet: true })), installed);

/** The harnesses the registry lists (`GET /v1/onboarding` `harnesses`), each with its install fact when the daemon has it, read quietly. */
const readHarnesses = (client: PluginClient) => async (): Promise<readonly Harness[]> =>
  (await endpointsClient(OnboardingEndpoints, client).view({ quiet: true })).harnesses ?? [];

/**
 * Installs the ticked tools through the machine's ONE install route (`POST /v1/runtimes/machine/tools/install`), naming the command each
 * plan showed so the daemon refuses if the machine changed since. A tool that did not install is the page's sentence (it stays, Next can
 * be pressed again); the sentence is the daemon's own and never the manager's raw output.
 */
const installTools =
  (client: PluginClient) =>
  async (targets: readonly InstallTarget[]): Promise<void> => {
    if (targets.length === 0) return;
    const result = ToolInstallResultSchema.parse(
      await client.call('POST /v1/runtimes/machine/tools/install', {
        body: {
          harnesses: targets.map(target => target.harness.key),
          shown: targets.map(target => ({ harness: target.harness.key, command: target.command })),
        },
      }),
    );
    const failed = result.outcomes.flatMap(outcome => {
      if (outcome.outcome !== 'failed') return [];
      const target = targets.find(candidate => candidate.harness.key === outcome.harness);
      const label = target?.harness.label ?? outcome.harness;
      return [{ harness: outcome.harness, sentence: installFailureSentence(label, outcome, target?.pinned === true) }];
    });
    // The machine's own scan is read again for the pages that follow (their "is it installed?" must see what was just installed).
    readSetupScanAhead(client);
    if (failed.length > 0) throw new InstallFailure(failed);
  };

/** What the install now running is doing, per tool, read quietly: a page, not a person, asked. */
const readProgress = (client: PluginClient) => async () =>
  ToolInstallProgressSchema.parse(
    await client.call('GET /v1/runtimes/machine/tools/install/progress', { quiet: true }),
  );

/** `progressMs` and `slowMs` are test seams (how often the page asks, and how long before Next is free). */
export function createAgentsPanel(
  client: PluginClient,
  timing: { readonly progressMs?: number; readonly slowMs?: number } = {},
) {
  const progress = readProgress(client);
  const read = readProviders(client);
  const readInstalled = readHarnesses(client);
  const installAll = installTools(client);
  return function AgentsPanel({ step }: PanelProps): ReactNode {
    // The flow started the machine's scan the moment it opened: this LOOKS at that read and nothing else (never a scan of its
    // own, never the machine's scan store), and a machine that wants a passkey for it, a failed read or no read simply shows the
    // registry's own words. Nothing is imported or written here.
    const models = useScanAhead(client);
    const hosts = useMemo(() => hostToolsOf(models), [models]);
    const install = useCallback((targets: readonly InstallTarget[]) => installAll(targets), []);
    return (
      <AgentsPage
        step={step}
        readHarnesses={readInstalled}
        readProviders={read}
        hosts={hosts}
        install={install}
        readProgress={progress}
        {...timing}
      />
    );
  };
}

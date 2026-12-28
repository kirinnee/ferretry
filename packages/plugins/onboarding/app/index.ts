import { type DeviceViewProps, forSubject, provideToShell, type ShellProvides } from '@ferretry/app';
import type { AppComponent, PanelProps, PluginClient, ScreenProps, SettingsProps } from '@ferretry/kernel/manifest';
import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { lazyComponent } from './lazy.ts';

/**
 * The views module (React), loaded on first use. The specifier is a Vite dynamic-import path, which keeps this module
 * free of React so the registry generator can load it before the app shell is in place.
 */
const loadViews = (): Promise<Record<string, unknown>> => import('./views/onboarding-views.tsx');

const stepsScreen = (client: PluginClient): AppComponent<ScreenProps> =>
  lazyComponent<ScreenProps>(async () =>
    ((await loadViews()).createStepsScreen as (client: PluginClient) => AppComponent<ScreenProps>)(client),
  );

const flowScreen = (client: PluginClient): AppComponent<ScreenProps> =>
  lazyComponent<ScreenProps>(async () =>
    ((await loadViews()).createSetupFlow as (client: PluginClient) => AppComponent<ScreenProps>)(client),
  );

const shellPanel =
  (
    name:
      | 'createNamePanel'
      | 'createAppearancePanel'
      | 'createAgentsPanel'
      | 'createSignInPanel'
      | 'createPermissionsPanel'
      | 'createHostToolsPanel'
      | 'createToolsLinePanel'
      | 'createTunnelProgramPanel'
      | 'createMcpPanel',
  ) =>
  (client: PluginClient): AppComponent<PanelProps> =>
    lazyComponent<PanelProps>(async () =>
      ((await loadViews())[name] as (client: PluginClient) => AppComponent<PanelProps>)(client),
    );

const stepperPanel = (client: PluginClient): AppComponent<PanelProps> =>
  lazyComponent<PanelProps>(async () =>
    ((await loadViews()).createStepperPanel as (client: PluginClient) => AppComponent<PanelProps>)(client),
  );

const toolsTab = (client: PluginClient): AppComponent<SettingsProps> =>
  lazyComponent<SettingsProps>(async () =>
    ((await loadViews()).createToolsTab as (client: PluginClient) => AppComponent<SettingsProps>)(client),
  );

const setupTab = (client: PluginClient): AppComponent<SettingsProps> =>
  lazyComponent<SettingsProps>(async () =>
    ((await loadViews()).createSetupTab as (client: PluginClient) => AppComponent<SettingsProps>)(client),
  );

/**
 * Onboarding's app half. The first run asks no daemon-less page of Onboarding: an empty device is sent to Access's Connect
 * page (`/pair`), and a machine just paired with steps waiting is handed to the setup flow by `steps-opener`. The shell does not
 * draw the steps; Onboarding does: `onboarding/steps` is its per-machine screen, which OFFERS the `onboarding.step` slot and draws one panel
 * slot per step the plugins declared (`subject = <plugin>.<stepId>`).
 */
export default provideToShell(
  implementApp(manifest, {
    build: ({ client }) => {
      const steps = stepsScreen(client);
      return {
        screens: {
          steps,
          setup: steps,
          flow: flowScreen(client),
        },
        panels: {
          'first-run-stepper': stepperPanel(client),
          'agents-step': forSubject('onboarding.agents', shellPanel('createAgentsPanel')(client)),
          'sign-in-step': forSubject('onboarding.sign-in', shellPanel('createSignInPanel')(client)),
          'name-step': forSubject('onboarding.name', shellPanel('createNamePanel')(client)),
          'permissions-step': forSubject('onboarding.permissions', shellPanel('createPermissionsPanel')(client)),
          'host-tools-step': forSubject('onboarding.host-tools', shellPanel('createHostToolsPanel')(client)),
          // A computer's first page: no ferret can start while tmux is missing (one line, gone when tmux is there).
          'tools-line': shellPanel('createToolsLinePanel')(client),
          // On Connections' card, where the tunnel lacks its program.
          'tunnel-program': shellPanel('createTunnelProgramPanel')(client),
          'appearance-step': forSubject('onboarding.appearance', shellPanel('createAppearancePanel')(client)),
          'mcp-step': forSubject('onboarding.mcp', shellPanel('createMcpPanel')(client)),
        },
        settings: { setup: setupTab(client), tools: toolsTab(client) },
        renderers: {},
      };
    },
  }),
  {
    // A just-paired machine with steps not looked at yet opens its steps page by itself (shell contract S3 device view).
    device: {
      'steps-opener': lazyComponent<DeviceViewProps>(async () =>
        ((await loadViews()).createStepsOpener as () => AppComponent<DeviceViewProps>)(),
      ) as NonNullable<ShellProvides['device']>[string],
    },
  },
);

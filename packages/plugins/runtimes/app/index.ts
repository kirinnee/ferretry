import type { AppComponent, PanelProps, SettingsProps } from '@ferretry/kernel/manifest';
import { implementApp } from '@ferretry/kernel/manifest';
import { forSubject, provideToShell } from '@ferretry/app';
import manifest from '../manifest.ts';
import type { LiveRuntimesClient } from './lib/client.ts';
import { lazyComponent } from './lazy.ts';
import { MACHINES_SECTION } from './features/fleet/shell/machine-route.ts';

type SettingsView = 'runtimes-settings' | 'profiles-settings' | 'model-sets-settings' | 'agents-settings';
type StepView = 'setup-transfer';
type PanelView =
  | 'runtime-picker'
  | 'account-picker-panels'
  | 'missing-tool'
  | 'works-with'
  | 'remove-in-use'
  | 'add-runtime-panel';

/**
 * A view module (React), loaded on first use. The specifier is a Vite dynamic-import variable (`./views/*.tsx`).
 */
const loadView = (name: SettingsView | StepView | PanelView): Promise<Record<string, unknown>> =>
  import(`./views/${name}.tsx`);

/** A Settings tab: its module exports `create…(client)`, called once the tab is first drawn. */
const settingsView = (name: SettingsView, factory: string, client: LiveRuntimesClient): AppComponent<SettingsProps> =>
  lazyComponent<SettingsProps>(async () =>
    ((await loadView(name))[factory] as (client: LiveRuntimesClient) => AppComponent<SettingsProps>)(client),
  );

/** A setup view: its module exports `create…(client)`, called once it is first drawn. */
const stepView = (name: StepView, factory: string, client: LiveRuntimesClient): AppComponent<SettingsProps> =>
  lazyComponent<SettingsProps>(async () =>
    ((await loadView(name))[factory] as (client: LiveRuntimesClient) => AppComponent<SettingsProps>)(client),
  );

/** The first-run "Bring your setup over?" page: a panel, so it is handed the setup flow's `step` host. */
const yourSetupPanel = (client: LiveRuntimesClient): AppComponent<PanelProps> =>
  lazyComponent<PanelProps>(async () =>
    (
      (await loadView('setup-transfer')).createYourSetupStep as (client: LiveRuntimesClient) => AppComponent<PanelProps>
    )(client),
  );

const pickerView = (client: LiveRuntimesClient): AppComponent<PanelProps> =>
  lazyComponent<PanelProps>(async () =>
    (
      (await loadView('runtime-picker')).createRuntimePicker as (client: LiveRuntimesClient) => AppComponent<PanelProps>
    )(client),
  );

/** The Add runtime form alone, for another page to place: `onMade` is told the new runtime's stored name. */
const addRuntimePanel = (client: LiveRuntimesClient): AppComponent<PanelProps> =>
  lazyComponent<PanelProps>(async () =>
    (
      (await loadView('add-runtime-panel')).createAddRuntimePanel as (
        client: LiveRuntimesClient,
      ) => AppComponent<PanelProps>
    )(client),
  );

/** The import wizard (Settings › Import): its module loads when the tab is first drawn. */
const importWizard = (client: LiveRuntimesClient): AppComponent<SettingsProps> =>
  lazyComponent<SettingsProps>(async () =>
    (await import('./features/import-wizard/import-step.tsx')).createImportStep(client),
  );

/** The install a sign-in offers when its tool is not on the machine (Logins' `logins.missing-tool` slot). */
const missingToolPanel = (client: LiveRuntimesClient): AppComponent<PanelProps> =>
  lazyComponent<PanelProps>(async () =>
    (
      (await loadView('missing-tool')).createMissingToolPanel as (
        client: LiveRuntimesClient,
      ) => AppComponent<PanelProps>
    )(client),
  );

/** Which harnesses can use a login, on its own page (Logins' `logins.works-with` slot). */
const worksWithPanel = (client: LiveRuntimesClient): AppComponent<PanelProps> =>
  lazyComponent<PanelProps>(async () =>
    ((await loadView('works-with')).createWorksWithPanel as (client: LiveRuntimesClient) => AppComponent<PanelProps>)(
      client,
    ),
  );

/** The choice a login's removal needs while runtimes still use it (Logins' `logins.remove-in-use` slot). */
const removeInUsePanel = (client: LiveRuntimesClient): AppComponent<PanelProps> =>
  lazyComponent<PanelProps>(async () =>
    (
      (await loadView('remove-in-use')).createRemoveInUsePanel as (
        client: LiveRuntimesClient,
      ) => AppComponent<PanelProps>
    )(client),
  );

const accountPanel = (
  client: LiveRuntimesClient,
  factory: 'createNewFerretAccountPanel' | 'createMoveAccountPanel',
): AppComponent<PanelProps> =>
  lazyComponent<PanelProps>(async () =>
    ((await loadView('account-picker-panels'))[factory] as (client: LiveRuntimesClient) => AppComponent<PanelProps>)(
      client,
    ),
  );

/**
 * Runtimes' app half: the four Settings tabs (`runtimes`, `profiles`, `model-sets`, `agents`), the runtime picker above the
 * composer, and the account picker it contributes to the two slots Ferrets' new-ferret and move pages offer. The views
 * are React and load on first use (`./lazy.ts`), so this module imports no React and stays loadable by the registry
 * generator before the app shell, which owns React, is in place.
 *
 * It claims the `#machines/<machine>/<tab>[/<item>]` fragment (`machineDetailHash`) with `strip: false` (shell contract
 * S3, m9): the shell never takes it out of the address, because the tabs' own router reads it there; the claim only
 * stops another plugin from declaring the same key.
 */
export default provideToShell(
  implementApp(manifest, {
    build: ({ client }) => ({
      settings: {
        runtimes: settingsView('runtimes-settings', 'createRuntimesSettings', client),
        profiles: settingsView('profiles-settings', 'createProfilesSettings', client),
        'model-sets': settingsView('model-sets-settings', 'createModelSetsSettings', client),
        import: importWizard(client),
        agents: settingsView('agents-settings', 'createAgentsSettings', client),
        transfer: stepView('setup-transfer', 'createTransferSettings', client),
      },
      panels: {
        'runtime-picker': pickerView(client),
        'new-ferret-account': accountPanel(client, 'createNewFerretAccountPanel'),
        'move-account': accountPanel(client, 'createMoveAccountPanel'),
        'add-runtime': addRuntimePanel(client),
        'missing-tool': missingToolPanel(client),
        'works-with': worksWithPanel(client),
        'remove-in-use': removeInUsePanel(client),
        // The first-run "Bring your setup over?" page, only for its own step.
        'onboarding-your-setup': forSubject('runtimes.your-setup', yourSetupPanel(client)),
      },
    }),
  }),
  { fragments: [{ form: 'keyed', key: MACHINES_SECTION, strip: false }] },
);

import { forSubject, provideToShell } from '@ferretry/app';
import type { AppComponent, PanelProps, PluginClient, ScreenProps, SettingsProps } from '@ferretry/kernel/manifest';
import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { wardenCommands } from './command-bar.ts';
import { lazyComponent } from './lazy.ts';

type ViewName =
  | 'warden-screen'
  | 'warden-settings'
  | 'warden-home'
  | 'warden-ferret'
  | 'warden-onboarding'
  | 'warden-offer';

/**
 * A view module (React), loaded on first use. The specifier is a Vite dynamic-import variable (`./views/*.tsx`), which
 * keeps this module free of React so the registry generator can load it before the app shell is in place.
 */
const loadView = (name: ViewName): Promise<Record<string, unknown>> => import(`./views/${name}.tsx`);

/** A component built by the view's factory with the plugin client, once the view has loaded. */
const viewOf = <Props>(name: ViewName, factory: string, client: PluginClient): AppComponent<Props> =>
  lazyComponent<Props>(async () =>
    ((await loadView(name))[factory] as (client: PluginClient) => AppComponent<Props>)(client),
  );

/**
 * Warden's app half: the `warden` page (live status, flags, verdicts, the report dialog, action statistics, "leave it
 * alone" and "investigate"), the `warden` Settings tab, and its two places on a computer's first page (the ferrets that wait on the owner, and when they were last checked),
 * and its two contributions to Ferrets' pages: what the Warden said about a ferret
 * (`ferret-warden`, a `ferret.side` panel) and "Ask the Warden to investigate now…" (`ask-warden-row`, a
 * `ferrets.actions-row` panel). The views are React and load on first use (`./lazy.ts`).
 */
export default provideToShell(
  implementApp(manifest, {
    build: ({ client }) => ({
      screens: { warden: viewOf<ScreenProps>('warden-screen', 'createWardenScreen', client) },
      panels: {
        'warden-needs': viewOf<PanelProps>('warden-home', 'createWardenNeedsPanel', client),
        'warden-foot': viewOf<PanelProps>('warden-home', 'createWardenFootPanel', client),
        'ferret-warden': viewOf<PanelProps>('warden-ferret', 'createWardenFerretPanel', client),
        'ferret-why': viewOf<PanelProps>('warden-ferret', 'createWardenWhyPanel', client),
        'ask-warden-row': viewOf<PanelProps>('warden-ferret', 'createAskWardenPanel', client),
        // The first-run step's body: one simple page (rules / + Jev / + LLM), only for its own step.
        'onboarding-step': forSubject(
          'warden.warden',
          viewOf<PanelProps>('warden-onboarding', 'createWardenOnboarding', client),
        ),
        // The same offer as one card on the setup's closing page, only for its own subject.
        'onboarding-offer': forSubject(
          'warden.offer',
          viewOf<PanelProps>('warden-offer', 'createWardenOfferCard', client),
        ),
      },
      settings: { warden: viewOf<SettingsProps>('warden-settings', 'createWardenSettings', client) },
    }),
  }),
  { commands: wardenCommands },
);

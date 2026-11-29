import { provideToShell } from '@ferretry/app';
import type { AppComponent, PanelProps, PluginClient, ScreenProps } from '@ferretry/kernel/manifest';
import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { asksCommands } from './command-bar.ts';
import { lazyComponent } from './lazy.ts';

type Surfaces = {
  readonly asks: AppComponent<ScreenProps>;
  readonly 'ferret-asks': AppComponent<PanelProps>;
};

/**
 * The view module (React), loaded on first use. The specifier is a Vite dynamic-import variable, so the registry generator,
 * which only inspects this module, never loads React.
 */
const loadSurfaces = (): Promise<Record<string, unknown>> => import(`./views/${'surfaces'}.tsx`);

/**
 * Asks' app half (§2.2): where the owner answers an ask when the Agenda plugin is off — a "Waiting on you" screen across the
 * machine's ferrets, and each ferret's own open asks above its composer. Both read and answer through the core per-ferret
 * routes `fy ask` calls, and neither draws when Agenda is on (Agenda is then how the owner sees asks).
 */
export default provideToShell(
  implementApp(manifest, {
    build: ({ client }) => {
      let surfaces: Promise<Surfaces> | undefined;
      const surfacesOf = (): Promise<Surfaces> => {
        surfaces ??= loadSurfaces().then(module =>
          (module.createSurfaces as (client: PluginClient) => Surfaces)(client),
        );
        return surfaces;
      };
      return {
        screens: { asks: lazyComponent<ScreenProps>(async () => (await surfacesOf()).asks) },
        panels: { 'ferret-asks': lazyComponent<PanelProps>(async () => (await surfacesOf())['ferret-asks']) },
      };
    },
  }),
  { commands: asksCommands },
);

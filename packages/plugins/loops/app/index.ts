import { provideToShell } from '@ferretry/app';
import type { AppComponent, PluginClient, ScreenProps, SettingsProps } from '@ferretry/kernel/manifest';
import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { lazyComponent } from './lazy.ts';

type Surfaces = {
  readonly screens: Record<string, AppComponent<ScreenProps>>;
  readonly settings: Record<string, AppComponent<SettingsProps>>;
};

/** The view module (React), loaded on first use: the specifier is a Vite dynamic-import variable, like the Board's. */
const loadSurfaces = (): Promise<Record<string, unknown>> => import(`./views/${'surfaces'}.tsx`);

/**
 * Loops' app half (PLAN §8.3): the list, a loop, its runs, "new from a template", "edit" and the project's limits as screens, and
 * the machine's ceiling with the brake as a Settings tab. Every act is a route the daemon judges; nothing here writes a file.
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
      const screen = (id: 'loops' | 'loop' | 'loop-runs' | 'loop-new' | 'loop-edit' | 'loop-settings') =>
        lazyComponent<ScreenProps>(async () => (await surfacesOf()).screens[id] as AppComponent<ScreenProps>);
      return {
        screens: {
          loops: screen('loops'),
          loop: screen('loop'),
          'loop-runs': screen('loop-runs'),
          'loop-new': screen('loop-new'),
          'loop-edit': screen('loop-edit'),
          'loop-settings': screen('loop-settings'),
        },
        settings: {
          loops: lazyComponent<SettingsProps>(
            async () => (await surfacesOf()).settings.loops as AppComponent<SettingsProps>,
          ),
        },
      };
    },
  }),
  {},
);

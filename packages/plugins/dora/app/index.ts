import type { AppComponent, PanelProps, PluginClient, ScreenProps } from '@ferretry/kernel/manifest';
import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { lazyComponent } from './lazy.ts';

/** DORA's app half: one closed section on a task's page, and the page of the last weeks it leads to. */
export default implementApp(manifest, {
  build: ({ client }) => ({
    screens: {
      weeks: lazyComponent<ScreenProps>(async () => {
        const view = await import('./views/weeks-screen.tsx');
        return (view.createWeeksScreen as (client: PluginClient) => AppComponent<ScreenProps>)(client);
      }),
    },
    panels: {
      'wish-time': lazyComponent<PanelProps>(async () => {
        const view = await import('./views/wish-panel.tsx');
        return (view.createWishPanel as (client: PluginClient) => AppComponent<PanelProps>)(client);
      }),
    },
  }),
});

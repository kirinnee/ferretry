import { provideToShell } from '@ferretry/app';
import type { AppComponent, PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { lazyComponent } from './lazy.ts';

/** DORA's app half: one closed section on a task's page. */
const half = implementApp(manifest, {
  build: ({ client }) => ({
    panels: {
      'wish-time': lazyComponent<PanelProps>(async () => {
        const view = await import('./views/wish-panel.tsx');
        return (view.createWishPanel as (client: PluginClient) => AppComponent<PanelProps>)(client);
      }),
    },
  }),
});

export default provideToShell(half);

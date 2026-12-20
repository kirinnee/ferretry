import { implementApp, type AppComponent, type PanelProps, type PluginClient } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { lazyComponent } from './lazy.ts';
import type { DetailTimer } from './lib/detail-client.ts';

/** The detail view loads on demand; its own polling observes round writes and quiet watch checks. */
export default implementApp(manifest, {
  build: ({ client }) => ({
    panels: {
      rounds: lazyComponent<PanelProps>(async () => {
        const view = await import(`./views/${'round-detail'}.tsx`);
        const timer: DetailTimer = {
          every: (read, milliseconds) => {
            const id = globalThis.setInterval(read, milliseconds);
            return () => globalThis.clearInterval(id);
          },
        };
        return (view.createRoundsPanel as (client: PluginClient, timer: DetailTimer) => AppComponent<PanelProps>)(
          client,
          timer,
        );
      }),
    },
  }),
});

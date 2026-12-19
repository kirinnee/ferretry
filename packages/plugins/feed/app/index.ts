import type { AppComponent, SettingsProps } from '@ferretry/kernel/manifest';
import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { lazyComponent } from './lazy.ts';

/**
 * Feed's app half: Settings › This machine › Updates & models (the last read, its age, the sentence for a refused read,
 * and Refresh). The view loads on first use, so this index holds no view code.
 */
export default implementApp(manifest, {
  build: ({ client }) => ({
    settings: {
      feed: lazyComponent<SettingsProps>(async () => {
        const view = (await import('./views/feed-settings.tsx')) as {
          createSettings: (client: unknown) => AppComponent<SettingsProps>;
        };
        return view.createSettings(client);
      }),
    },
  }),
});

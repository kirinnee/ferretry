import { PanelSlot } from '@ferretry/app';
import { implementApp } from '@ferretry/kernel/manifest';
import { createElement } from 'react';
import manifest from '../manifest.ts';
import { createAddedByYouPanel } from './views/added-by-you.tsx';
import { ListNoticePanel } from './views/list-notice.tsx';

/**
 * Plugin Host's app half: the two pieces it puts on Settings › General › Plugins (docs/plugin-loading.md § Settings), through the
 * kernel's slots. `plugins.more` holds "Added by you": each added plugin, its state, and Approve, Logs and Remove (Approve opens
 * the agenda ask: this page approves nothing itself). `plugins.notice` holds what must be said first: a list this app did not trust,
 * an old list, a parked plugin. The page reads the app's own loader for this machine (the signed list, what each entry resolved to
 * and where its client half runs from) and the daemon's `GET /v1/plugins/added`. The daemon serves the signed list
 * (`GET /v1/plugins/list`) and every client half the app loads. Plugin Host off: both slots draw nothing and the switches work.
 */
export default implementApp(manifest, {
  build: ({ client }) => ({
    panels: {
      'added-by-you': createAddedByYouPanel(client, (daemon, id) =>
        createElement(PanelSlot, { daemon, slot: 'plugin-host.row', props: { pluginId: id } }),
      ),
      'list-notice': ListNoticePanel,
    },
  }),
});

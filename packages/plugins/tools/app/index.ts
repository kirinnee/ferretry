import { daemonOfClient } from '@ferretry/app';
import { implementApp } from '@ferretry/kernel/manifest';
import { createElement } from 'react';
import manifest from '../manifest.ts';
import { ToolsTab } from './features/tools-tab.tsx';

/** Tools' app half: Settings › Project tools, over this machine's own client. */
export default implementApp(manifest, {
  build: ({ client }) => ({
    settings: {
      tools: () => {
        const daemon = daemonOfClient(client);
        return createElement(ToolsTab, { key: daemon, client, daemon });
      },
    },
  }),
});

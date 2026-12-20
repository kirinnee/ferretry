import { implementApp } from '@ferretry/kernel/manifest';
import { createElement } from 'react';
import manifest from '../manifest.ts';
import { ProxyTab } from './features/proxy-tab.tsx';

/** Proxies' app half: Settings › machine › Proxy, over this machine's own client. */
export default implementApp(manifest, {
  build: ({ client }) => ({ settings: { proxy: () => createElement(ProxyTab, { client }) } }),
});

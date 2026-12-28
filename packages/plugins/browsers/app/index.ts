import { provideToShell, type ShellProvides } from '@ferretry/app';
import { implementApp } from '@ferretry/kernel/manifest';
import { createElement } from 'react';
import manifest from '../manifest.ts';
import { BrowserPanel } from './features/browser/browser-panel.tsx';
import { PageOpenedListener } from './features/browser/page-opened-listener.tsx';
import { PageOpenedMark } from './features/browser/page-opened-mark.tsx';
import { BrowserTab } from './features/settings/browser-tab.tsx';
import { BrowserPicturePanel } from './features/settings/browser-picture-panel.tsx';
import { OpenLinksInPanel } from './features/settings/open-links-in-panel.tsx';
import { browserLoginPort, DaemonBrowserLoginStore } from './lib/browser-login.ts';
import { referenceProofHooks } from './reference-proof-hooks.ts';
import { linkProvisionFor } from './lib/link-provision.ts';
import type { BrowserDaemon } from './lib/scope.ts';
import { daemonOfClient } from '@ferretry/app';

/**
 * The Browsers app half (§2.3): the browser panel in a ferret's side pane (`ferret.side`, today's browser tab of the
 * session workspace), Settings › Browser (today's machine Browser tab) and the `%browser:` reference chip. The shell
 * builds one half per daemon and hands it that daemon's own client, which every view rides: the page list, the
 * actions and the guarded display socket, the control reads, and the tab's state, proxy test and configuration.
 */
export default provideToShell(
  implementApp(manifest, {
    build: ({ client }) => {
      const daemon: BrowserDaemon = { daemonId: daemonOfClient(client) ?? 'this-daemon', client };
      // The human sign-in window is daemon-global and its status is a live credential, so the store is built here,
      // per daemon, over THIS daemon's own guarded client: no store is shared between two paired daemons.
      const loginStore = new DaemonBrowserLoginStore(({ client: bound }) => browserLoginPort(bound));
      return {
        panels: {
          // Drawn from `shell.deviceSettings` (no daemon), never from a machine's half.
          'open-links-in': () => null,
          'browser-picture': () => null,
          // `ferrets.list-row-mark`: the row of the ferret whose page opened where the owner was not looking.
          'page-opened': ({ subject }) =>
            subject === undefined ? null : createElement(PageOpenedMark, { daemon: daemon.daemonId, ferret: subject }),
          browser: ({ subject, intent }) =>
            subject === undefined
              ? null
              : createElement(BrowserPanel, {
                  daemon,
                  sessionId: subject,
                  loginStore,
                  ...(intent === undefined ? {} : { intent }),
                }),
        },
        settings: {
          browser: () => createElement(BrowserTab, { client }),
        },
        renderers: {
          'reference:%browser': ({ value }) =>
            createElement(
              'code',
              { className: 'kt-reference kt-reference--browser' },
              `%browser:${typeof value === 'string' ? value : ''}`,
            ),
        },
      };
    },
  }),
  {
    // A page the agent opens (`browsers.page-changed`): heard on every page, once per machine, so a ferret's row gets its dot
    // whether or not its chat is open, and the ferret on screen switches to the page.
    background: { 'page-opened': PageOpenedListener },
    hooks: referenceProofHooks,
    // S7: where a tap on an external link opens, built per machine over Browsers' own client there.
    links: linkProvisionFor,
    // Settings › This device (S4): "Open links in" and "Picture in Browser". No machine, no client.
    deviceSettings: {
      'open-links-in': OpenLinksInPanel as NonNullable<ShellProvides['deviceSettings']>[string],
      'browser-picture': BrowserPicturePanel as NonNullable<ShellProvides['deviceSettings']>[string],
    },
  },
);

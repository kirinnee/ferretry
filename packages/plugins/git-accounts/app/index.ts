import { provideToShell } from '@ferretry/app';
import { implementApp } from '@ferretry/kernel/manifest';
import { createElement } from 'react';
import manifest from '../manifest.ts';
import { ConnectPanel } from './features/connect/connect-panel.tsx';
import { GhProgramLine } from './features/gh-program/gh-program.tsx';
import { GitSignedOutRequestSource } from './features/sign-in-request/sign-in-request-kind.tsx';
import { createSignedOutPanel } from './features/home/signed-out-panel.tsx';
import { createLeavesPanel } from './features/leaves/leaves.tsx';
import { accountsTab, githubTab } from './surfaces.tsx';
import { projectKeyStatus } from './lib/project-key-status.ts';

/**
 * Projects' hook (`PROJECTS_CONNECT_ACCOUNT_HOOK`), given by name: the name and the shape are the whole agreement. The
 * Create-a-project flow draws THIS card, so connecting inside it is the same consent words, code card, quiet polls and
 * passkey press as the settings tab, not a copy of them.
 */
const CONNECT_ACCOUNT_HOOK = 'projects.connect-account';

/**
 * Git accounts' app half, built per machine with that machine's client: the GitHub accounts settings tab (list the
 * connected accounts, connect one by the device flow after the consent words, remove one), and the connect card the
 * Create-a-project flow mounts. Only logins, key titles and the short user code are ever drawn; no token reaches a
 * browser.
 */
export default provideToShell(
  implementApp(manifest, {
    build: ({ client }) => ({
      settings: { accounts: accountsTab(client), github: githubTab(client) },
      panels: { 'signed-out': createSignedOutPanel(client), 'gh-leaves': createLeavesPanel(client) },
    }),
  }),
  {
    // The Requests window Asks owns draws this machine's signed-out GitHub accounts (a view that draws nothing).
    background: { 'sign-in-requests': GitSignedOutRequestSource },
    hooks: {
      // Built once per daemon over this plugin's own client, so `panel` is one component for as long as that client lasts.
      [CONNECT_ACCOUNT_HOOK]: ({ client }) => ({
        projectKeyStatus: (project: string, accounts: readonly string[]) => projectKeyStatus(client, project, accounts),
        ghProgram: () => createElement(GhProgramLine, { client }),
        panel: ({
          connected,
          onConnected,
          expectedLogin,
        }: {
          readonly connected: number;
          readonly onConnected: (id: string) => void;
          readonly expectedLogin?: string;
        }) =>
          createElement(ConnectPanel, {
            client,
            connected,
            onConnected,
            ...(expectedLogin === undefined ? {} : { expectedLogin }),
          }),
      }),
    },
  },
);

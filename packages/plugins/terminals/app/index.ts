import { daemonOfClient, provideToShell } from '@ferretry/app';
import { endpointsClient, implementApp } from '@ferretry/kernel/manifest';
import { createElement } from 'react';
import { TerminalsEndpoints } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { browserTerminalDeckHost } from './components/session-terminal-deck.tsx';
import { AgentProcessCard, agentProcessOf } from './features/workspace/agent-process-card.tsx';
import { ConsolePanel, ProcessesPanel, TerminalsPanel } from './features/workspace/terminal-panels.tsx';
import { limitsCommands } from './features/settings/limits-command.ts';
import { LimitsSurface } from './features/settings/limits-settings.tsx';
import { TerminalSlotsSettings } from './features/settings/terminal-slots-settings.tsx';
import { createLimitsFootPanel } from './features/home/limits-foot.tsx';
import { referenceProofHooks } from './reference-proof-hooks.ts';
import { pluginTerminalDeckDependencies } from './lib/plugin-client.ts';
import { daemonConnection } from './shell.ts';

/**
 * The daemon a half's views speak to. The shell builds one half per daemon (§9.6) and hands it that daemon's own
 * client, so the views' `connection` only names "this half's daemon": it keys their state and is handed back to the
 * dependencies, which ignore it and ride the client.
 */
const THIS_DAEMON = daemonConnection('this-daemon');

/**
 * The Terminals app half (§2.3): the terminal deck in a ferret's side pane (today's `session-terminal-deck.tsx`),
 * Settings › Terminals (today's `terminal-slots-settings.tsx`) and the `%terminal:` reference chip. Each view is
 * today's component, unchanged, given dependencies over the shell's per-daemon client (`lib/plugin-client.ts`).
 */
export default provideToShell(
  implementApp(manifest, {
    build: ({ client }) => {
      const dependencies = pluginTerminalDeckDependencies(client, browserTerminalDeckHost());
      const api = endpointsClient(TerminalsEndpoints, client);
      // ONE function for the half's life: the panels read in an effect keyed on it, so a new arrow per render re-sent
      // their read on every re-render of the app — and a refused read re-rendered the app (A555 r7).
      const createSlotsClient = async () => api;
      return {
        panels: {
          'limits-foot': createLimitsFootPanel(client, api),
          terminals: ({ subject, intent }) =>
            subject === undefined
              ? null
              : createElement(TerminalsPanel, {
                  connection: THIS_DAEMON,
                  subject,
                  dependencies,
                  ...(intent === undefined ? {} : { intent }),
                }),
          // A ferret with no pane (dsh, on the ACP runner) is handed `agentProcess` by the chat: the card stands where the Console would.
          console: props => {
            if (props.subject === undefined) return null;
            const facts = agentProcessOf(props);
            return facts === undefined
              ? createElement(ConsolePanel, { connection: THIS_DAEMON, subject: props.subject, client })
              : createElement(AgentProcessCard, { facts });
          },
          processes: ({ subject }) =>
            subject === undefined ? null : createElement(ProcessesPanel, { connection: THIS_DAEMON, subject, client }),
        },
        settings: {
          terminals: () =>
            createElement(TerminalSlotsSettings, { connection: THIS_DAEMON, createClient: createSlotsClient }),
          // Read-only: limits change only through limits.yaml (docs/ferret-limits.md).
          limits: () => createElement(LimitsSurface, { api, daemon: daemonOfClient(client) ?? '' }),
        },
        renderers: {
          'reference:%terminal': ({ value }) =>
            createElement(
              'code',
              { className: 'kt-reference kt-reference--terminal' },
              `%terminal:${typeof value === 'string' ? value : ''}`,
            ),
        },
      };
    },
  }),
  // The command bar finds Settings › Ferret limits by the words a person types when the machine is slow.
  { commands: limitsCommands, hooks: referenceProofHooks },
);

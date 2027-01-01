/**
 * The views Asks puts in the app, built for one daemon's client: the Inbox without an Agenda, a ferret's own asks
 * above its composer, a task's on its page. Loaded on first use (`../index.ts`), so the app half imports no React until one is drawn.
 */
import { daemonOfClient } from '@ferretry/app';
import type { PanelProps, PluginClient, ScreenProps } from '@ferretry/kernel/manifest';
import { createHomeNeedsPanel } from '../features/home/home-needs-panel.tsx';
import { FerretAsksPanel } from '../features/asks/ferret-asks-panel.tsx';
import { createItemRulesPanel } from '../features/asks/item-rules.tsx';
import { RulesPanel } from '../features/asks/rules-panel.tsx';
import { TaskQuestionsPanel } from '../features/asks/task-questions-panel.tsx';
import { WaitingScreen } from '../features/asks/waiting-screen.tsx';

export function createSurfaces(client: PluginClient) {
  const daemon = daemonOfClient(client);
  return {
    asks: (_props: ScreenProps) => <WaitingScreen client={client} daemon={daemon} />,
    'ferret-asks': ({ subject }: PanelProps) =>
      subject === undefined ? null : <FerretAsksPanel client={client} daemon={daemon} ferret={subject} />,
    rules: ({ subject }: PanelProps) =>
      subject === undefined ? null : <RulesPanel client={client} ferret={subject} />,
    'item-rules': createItemRulesPanel(client),
    'home-needs': createHomeNeedsPanel(client),
    'task-questions': ({ subject }: PanelProps) =>
      subject === undefined ? null : <TaskQuestionsPanel client={client} daemon={daemon} task={subject} />,
  };
}

/** The Requests modal's host, mounted once per paired machine by the shell (`shell.background`). */
export { RequestsHost } from '../features/requests/requests-host.tsx';

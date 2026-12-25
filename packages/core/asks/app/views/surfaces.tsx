/**
 * The two views Asks puts in the app, built for one daemon's client: the "Waiting on you" screen and a ferret's own asks
 * above its composer. Loaded on first use (`../index.ts`), so the app half imports no React until one is drawn.
 */
import { daemonOfClient } from '@ferretry/app';
import type { PanelProps, PluginClient, ScreenProps } from '@ferretry/kernel/manifest';
import { createHomeNeedsPanel } from '../features/home/home-needs-panel.tsx';
import { FaceFeedPanel } from '../features/face/face-feed-panel.tsx';
import { FerretAsksPanel } from '../features/asks/ferret-asks-panel.tsx';
import { WaitingScreen } from '../features/asks/waiting-screen.tsx';

export function createSurfaces(client: PluginClient) {
  const daemon = daemonOfClient(client);
  return {
    asks: (_props: ScreenProps) => <WaitingScreen client={client} daemon={daemon} />,
    'ferret-asks': ({ subject }: PanelProps) =>
      subject === undefined ? null : <FerretAsksPanel client={client} daemon={daemon} ferret={subject} />,
    'home-needs': createHomeNeedsPanel(client),
    'face-feed': (props: PanelProps) => <FaceFeedPanel daemon={daemon} props={props} />,
  };
}

/** The Requests modal's host, mounted once per paired machine by the shell (`shell.background`). */
export { RequestsHost } from '../features/requests/requests-host.tsx';

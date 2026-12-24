/** The view the first page's "Ferrets now" card is loaded from (`../index.ts`): built over one machine's client, on first use. */
import type { AppComponent, PanelProps } from '@ferretry/kernel/manifest';
import { HomeFerretsCard } from '../features/home/home-ferrets-card.tsx';
import { HomeParked } from '../features/home/home-parked-panel.tsx';
import type { LiveFerretsClient } from '../lib/client.ts';

export const createHomeFerretsPanel = (client: LiveFerretsClient): AppComponent<PanelProps> =>
  function HomeFerretsPanel() {
    return <HomeFerretsCard client={client} />;
  };

export const createHomeParkedPanel = (client: LiveFerretsClient): AppComponent<PanelProps> =>
  function HomeParkedPanel() {
    return <HomeParked client={client} />;
  };

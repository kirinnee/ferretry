/** The view the `face.feed` panel is loaded from (`../index.ts`): built over one machine's client, on first use. */
import type { AppComponent, PanelProps } from '@ferretry/kernel/manifest';
import { FaceFeedPanel } from '../features/face/face-feed-panel.tsx';
import type { LiveFerretsClient } from '../lib/client.ts';

export const createFaceFeedPanel = (client: LiveFerretsClient): AppComponent<PanelProps> =>
  function FaceFeed(props: PanelProps) {
    return <FaceFeedPanel client={client} props={props} />;
  };

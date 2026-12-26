import type { AppComponent, PanelProps, PluginClient, ScreenProps } from '@ferretry/kernel/manifest';
import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { lazyComponent } from './lazy.ts';

/** The view module (React), loaded on first use: a Vite dynamic-import variable, so the registry generator never loads React. */
const loadSurfaces = (): Promise<Record<string, unknown>> => import(`./views/${'surfaces'}.tsx`);

/** Topics' app half: the list of topics (`topics`), the topic's page (`topic/:topic`), a ferret's topics beside its chat (`ferret.side`), and one page of a topic inside an item of the Agenda (`agenda.item-topic-page`). */
export default implementApp(manifest, {
  build: ({ client }) => ({
    screens: {
      topics: lazyComponent<ScreenProps>(async () =>
        ((await loadSurfaces()).createTopicsScreen as (client: PluginClient) => AppComponent<ScreenProps>)(client),
      ),
      topic: lazyComponent<ScreenProps>(async () =>
        ((await loadSurfaces()).createTopicScreen as (client: PluginClient) => AppComponent<ScreenProps>)(client),
      ),
    },
    panels: {
      topic: lazyComponent<PanelProps>(async () =>
        ((await loadSurfaces()).createFerretTopicPanel as (client: PluginClient) => AppComponent<PanelProps>)(client),
      ),
      'item-topic-page': lazyComponent<PanelProps>(
        async () => (await loadSurfaces()).ItemTopicPage as AppComponent<PanelProps>,
      ),
    },
  }),
});

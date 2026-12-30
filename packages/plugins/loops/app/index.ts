import type { AppComponent, PanelProps, PluginClient, RendererProps } from '@ferretry/kernel/manifest';
import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { lazyComponent } from './lazy.ts';

/** The view module (React), loaded on first use: a Vite dynamic-import variable, so the registry generator never loads React. */
const loadSurfaces = (): Promise<Record<string, unknown>> => import(`./views/${'surfaces'}.tsx`);

/**
 * The app half: the Watches tab of the Agenda's topic page (`agenda.topic-watches`), the checks in its Log tab (`agenda.topic-checks`), Work
 * E16, the watch on its task's own page (`card.detail`), and the cards of this plugin's items. The rounds panels of a task's page are the `rounds` plugin's.
 */
export default implementApp(manifest, {
  build: ({ client }) => {
    let surfaces: Promise<{ readonly panels: Record<string, AppComponent<PanelProps>> }> | undefined;
    const surfacesOf = (): Promise<{ readonly panels: Record<string, AppComponent<PanelProps>> }> => {
      surfaces ??= loadSurfaces().then(module =>
        (
          module.createSurfaces as (client: PluginClient) => {
            readonly panels: Record<string, AppComponent<PanelProps>>;
          }
        )(client),
      );
      return surfaces;
    };
    return {
      // The Agenda's ask page draws a watch waiting for approval and a stopped loop with these cards (raiser `loops`).
      renderers: {
        'ask:loops': lazyComponent<RendererProps>(async () => {
          const view = await import('./features/ask-cards/renderer.tsx');
          return view.loopsAskRenderer(client);
        }),
      },
      panels: {
        'topic-watches': lazyComponent<PanelProps>(
          async () => (await surfacesOf()).panels['topic-watches'] as AppComponent<PanelProps>,
        ),
        'topic-checks': lazyComponent<PanelProps>(
          async () => (await surfacesOf()).panels['topic-checks'] as AppComponent<PanelProps>,
        ),
        'task-watch': lazyComponent<PanelProps>(
          async () => (await surfacesOf()).panels['task-watch'] as AppComponent<PanelProps>,
        ),
      },
    };
  },
});

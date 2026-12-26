import type { AppComponent, PanelProps, PluginClient, RendererProps } from '@ferretry/kernel/manifest';
import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { lazyComponent } from './lazy.ts';

/** The view module (React), loaded on first use: a Vite dynamic-import variable, so the registry generator never loads React. */
const loadSurfaces = (): Promise<Record<string, unknown>> => import(`./views/${'surfaces'}.tsx`);

/**
 * Loops' app half: the Watches tab of the Agenda's topic page (`agenda.topic-watches`) and the checks in its Log tab (`agenda.topic-checks`), Work E16,
 * and the rounds panel of the detail view (E17; its own polling observes round writes and quiet watch checks). The list, a loop, its runs and the
 * settings are still to come (L4), so it declares no screen.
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
        rounds: lazyComponent<PanelProps>(async () => {
          const view = await import('./views/round-detail.tsx');
          return view.createRoundsPanel(client);
        }),
        loop: lazyComponent<PanelProps>(async () => {
          const view = await import('./views/loop-part.tsx');
          return view.createLoopPanel(client);
        }),
        'ask-to-merged': lazyComponent<PanelProps>(async () => {
          const view = await import('./features/ask-to-merged/view.tsx');
          return view.createAskToMergedPanel(client);
        }),
      },
    };
  },
});

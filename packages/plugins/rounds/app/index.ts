import type { PanelProps } from '@ferretry/kernel/manifest';
import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { lazyComponent } from './lazy.ts';

/**
 * Loops' app half: the rounds panel of a task's detail view (E17; its own polling observes round writes and quiet watch checks) and
 * "From ask to merge". The list, a loop, its runs and the settings are still to come (L4), so it declares no screen.
 */
export default implementApp(manifest, {
  build: ({ client }) => ({
    panels: {
      rounds: lazyComponent<PanelProps>(async () => {
        const view = await import('./views/round-detail.tsx');
        return view.createRoundsPanel(client);
      }),
      'ask-to-merged': lazyComponent<PanelProps>(async () => {
        const view = await import('./features/ask-to-merged/view.tsx');
        return view.createAskToMergedPanel(client);
      }),
    },
  }),
});

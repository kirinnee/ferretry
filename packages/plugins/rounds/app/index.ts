import { provideToShell } from '@ferretry/app';
import type { PanelProps, ScreenProps } from '@ferretry/kernel/manifest';
import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { lazyComponent } from './lazy.ts';
import { referenceProofHooks } from './reference-proof-hooks.ts';

/**
 * Loops' app half: the rounds panel of a task's detail view (E17; its own polling observes round writes and quiet watch checks) and
 * "From ask to merge", and one loop's page, where a `~L4` in a text leads: a tab of `loops` beside the chat, or `loop/:loop`. The settings are still to come (L4).
 */
const half = implementApp(manifest, {
  build: ({ client }) => ({
    screens: {
      loop: lazyComponent<ScreenProps>(async () => {
        const view = await import('./views/loop-screen.tsx');
        return view.createLoopScreen(client);
      }),
    },
    panels: {
      loops: lazyComponent<PanelProps>(async () => {
        const view = await import('./views/loops-panel.tsx');
        return view.createLoopsPanel(client);
      }),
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

export default provideToShell(half, { hooks: referenceProofHooks });

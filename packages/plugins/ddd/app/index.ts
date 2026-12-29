import type { PanelProps } from '@ferretry/kernel/manifest';
import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { lazyComponent } from './lazy.ts';

/**
 * DDD's app half: one small section, in the slots of a task's page, a topic's page and an item's page, which says which bounded context the
 * thing stands in. The one panel is read and drawn the same on all three; its view loads on first use.
 */
export default implementApp(manifest, {
  build: ({ client }) => {
    const mark = lazyComponent<PanelProps>(async () => {
      const view = await import('./views/mark-panel.tsx');
      return view.createMarkPanel(client);
    });
    return { panels: { 'mark-task': mark, 'mark-topic': mark, 'mark-item': mark } };
  },
});

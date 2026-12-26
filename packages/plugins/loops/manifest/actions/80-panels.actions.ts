/** The Watches tab of the Agenda's topic page and the checks in its Log tab (Work E16, `app/views/topic-watches.tsx`, `app/views/topic-checks.tsx`), the task page's sections, and the ask renderer. */
import { manifestFragment, panel, renderer } from '@ferretry/kernel/manifest';
import { TOPIC_CHECKS_SLOT, TOPIC_WATCHES_SLOT } from '../../contract/index.ts';

export default manifestFragment({
  ui: {
    panels: [
      panel(TOPIC_WATCHES_SLOT, { id: 'topic-watches', order: 10 }),
      panel(TOPIC_CHECKS_SLOT, { id: 'topic-checks', order: 10 }),
      panel('card.detail', { id: 'rounds', order: 20 }),
      panel('card.detail', { id: 'loop', order: 25 }),
      panel('card.detail', { id: 'ask-to-merged', order: 30 }),
    ],
    renderers: [renderer('ask', { source: 'loops' })],
  },
});

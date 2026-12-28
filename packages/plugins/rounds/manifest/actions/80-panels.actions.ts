/** The sections of the task page that are Loops': the rounds, and the way from ask to merge. */
import { manifestFragment, panel } from '@ferretry/kernel/manifest';

export default manifestFragment({
  ui: {
    panels: [
      panel('card.detail', { id: 'rounds', order: 20 }),
      panel('card.detail', { id: 'ask-to-merged', order: 30 }),
    ],
  },
});

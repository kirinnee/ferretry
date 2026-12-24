/** What Asks puts in the app: the "Waiting on you" screen, and a ferret's own asks above its composer. */
import { manifestFragment, panel, screen } from '@ferretry/kernel/manifest';

export default manifestFragment({
  ui: {
    screens: [
      screen('asks', {
        path: 'asks',
        title: 'Waiting on you',
        nav: { label: 'Waiting on you', icon: 'inbox', order: 11 },
      }),
    ],
    panels: [
      // Conversation's `conversation.above-composer` slot (its contract names it, `CONVERSATION_ABOVE_COMPOSER_SLOT`),
      // written out here as Agenda writes it: Asks is core and may not import a plugin's contract.
      panel('conversation.above-composer', { id: 'ferret-asks', order: 41 }),
      // A computer's first page (`docs/home-page.md`): the cards to act on, when Agenda is off (with Agenda on this draws nothing).
      panel('home.needs', { id: 'home-needs', order: 10 }),
      // How many wait on the person, and whether something real asks, for a face the person chose (`app/features/face/face-feed-panel.tsx`, piece 7).
      panel('face.feed', { id: 'face-feed', order: 20 }),
    ],
  },
});

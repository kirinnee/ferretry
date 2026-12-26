/** What Asks puts in the app: the Requests screen (its own entry and number, the Agenda on or off), a ferret's own asks above its composer, and a task's on its page. */
import { manifestFragment, panel, screen } from '@ferretry/kernel/manifest';

export default manifestFragment({
  ui: {
    screens: [
      screen('asks', {
        path: 'asks',
        title: 'Requests',
        nav: { label: 'Requests', icon: 'inbox', order: 11 },
      }),
    ],
    panels: [
      // Conversation's `conversation.above-composer` slot (its contract names it, `CONVERSATION_ABOVE_COMPOSER_SLOT`),
      // written out here as Agenda writes it: Asks is core and may not import a plugin's contract.
      panel('conversation.above-composer', { id: 'ferret-asks', order: 41 }),
      // A computer's first page (`docs/home-page.md`): the cards to act on, when Agenda is off (with Agenda on this draws nothing).
      panel('home.needs', { id: 'home-needs', order: 10 }),
      // What a task asks the owner, on the task's page (Board's slot), when Agenda is off.
      panel('card.detail', { id: 'task-questions', order: 5 }),
    ],
  },
});

/** What Asks puts in the app: the Inbox page for a machine with no Agenda (the same entry, name and icon the Agenda's page wears), a ferret's own asks above its composer, and a task's on its page. */
import { manifestFragment, panel, screen } from '@ferretry/kernel/manifest';

export default manifestFragment({
  ui: {
    screens: [
      // The address notifications and old links name: always there; with the Agenda on it points at the Inbox that is the Agenda.
      screen('asks', { path: 'asks', title: 'Inbox' }),
      // THE ONE INBOX with no Agenda: the same entry in the same place with the same name as the Agenda's page, and the Agenda's own addresses lead
      // here while it is off (a person standing on an agenda page, an old link, a notification). While the Agenda is on this is no place at all.
      screen('inbox', {
        path: 'agenda/:ferret?/:ask?',
        title: 'Inbox',
        nav: { label: 'Inbox', icon: 'inbox', order: 11, insteadOf: 'agenda.agenda' },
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

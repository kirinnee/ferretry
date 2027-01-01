/** What Asks puts in the app: the Inbox page for a machine with no Agenda (the same entry, name and icon the Agenda's page wears), a ferret's own asks above its composer, and a task's on its page. */
import { manifestFragment, panel, screen } from '@ferretry/kernel/manifest';

export default manifestFragment({
  ui: {
    screens: [
      // The address notifications and old links name: always there; with the Agenda on it points at the Inbox that is the Agenda.
      screen('asks', { path: 'asks', title: 'Inbox', layer: 'overlay' }),
      // THE ONE INBOX with no Agenda: the same entry in the same place with the same name as the Agenda's page (`nav.insteadOf`: while the Agenda is
      // on this is no place at all). Its own address: the router picks a screen by its path alone, so it may not share one with the Agenda's.
      screen('inbox', {
        path: 'inbox',
        title: 'Inbox',
        // An overlay like the Agenda's page it stands in for: the same frame, head and way back, with the Agenda on or off.
        layer: 'overlay',
        nav: { label: 'Inbox', icon: 'inbox', order: 11, insteadOf: 'agenda.agenda' },
      }),
    ],
    panels: [
      // Conversation's `conversation.above-composer` slot (its contract names it, `CONVERSATION_ABOVE_COMPOSER_SLOT`),
      // written out here as Agenda writes it: Asks is core and may not import a plugin's contract.
      panel('conversation.above-composer', { id: 'ferret-asks', order: 41 }),
      // The rules the ferret keeps from the owner: a tab of the ferret's side panel like every other.
      panel('ferret.side', { id: 'rules', order: 12 }),
      panel('agenda.item-notes', { id: 'item-rules', order: 20 }),
      // A computer's first page (`docs/home-page.md`): the cards to act on, when Agenda is off (with Agenda on this draws nothing).
      panel('home.needs', { id: 'home-needs', order: 10 }),
      // What a task asks the owner, on the task's page (Board's slot), when Agenda is off.
      panel('card.detail', { id: 'task-questions', order: 5 }),
    ],
  },
});

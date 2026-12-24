/** The screens, panels, the settings tab and the renderers Board draws. */
import { manifestFragment, panel, renderer, screen, settingsTab } from '@ferretry/kernel/manifest';
import { DECISION_ACTION_SLOT, TOPIC_HEALTH_SLOT, TOPIC_TASKS_SLOT } from '../../contract/index.ts';

export default manifestFragment({
  ui: {
    screens: [
      screen('board', { path: 'board/:project?', nav: { label: 'Board', icon: 'columns', order: 30 } }),
      screen('task', { path: 'task/:id' }),
      // Links to the old address sit in transcripts and agenda text: the screen stays, and sends the reader to `task/:id`.
      screen('card', { path: 'card/:id' }),
    ],
    panels: [
      panel('ferret.side', { id: 'cards-of-ferret', order: 20 }),
      panel('card.detail', { id: 'card-progress', order: 10 }),
      // The Agenda's topic page (Work E16): the topic's tasks in the nine lanes, and its health line (`app/views/topic-tasks.tsx`).
      panel(TOPIC_TASKS_SLOT, { id: 'topic-tasks', order: 10 }),
      panel(TOPIC_HEALTH_SLOT, { id: 'topic-health', order: 10 }),
      // The spec gate on a Decisions row of that page: the version a spec waits on and the owner's Approve (`app/views/spec-gate.tsx`).
      panel(DECISION_ACTION_SLOT, { id: 'decision-action', order: 10 }),
      // The spec and the cards of an item's `from-work` tab (`app/views/item-work.tsx`); the slot is written as the Agenda names it.
      panel('agenda.item-work', { id: 'item-work', order: 10 }),
    ],
    settings: [settingsTab('board', { icon: 'columns', group: 'agent-settings', label: 'Board', order: 40 })],
    renderers: [
      renderer('reference', { prefix: '&' }),
      // A `task` or `board` block in chat (Conversation's fence): the mini board and its lanes, from this board.
      renderer('reference', { prefix: '&board' }),
    ],
  },
});

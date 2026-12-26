/** The panels Agenda mounts on other surfaces: the composer's agenda line, the nav's needs-you list, the device mute. */
import { manifestFragment, panel } from '@ferretry/kernel/manifest';
import { TOPIC_DECISIONS_SLOT, TOPIC_LOG_SLOT } from '../../contract/topic-slots.ts';

export default manifestFragment({
  ui: {
    panels: [
      // The agenda line and its drawer, directly above the composer. The slot is Conversation's (its contract names it,
      // `CONVERSATION_ABOVE_COMPOSER_SLOT`); written out here as Claude Code writes it, and the shell's slot test pairs the names.
      panel('conversation.above-composer', { id: 'ferret-agenda-line', order: 40 }),
      // The owner's reply on an item, drawn as a card in place of its words (Conversation's `conversation.row-body` slot; it sits after Voice's
      // markers, which hand a message they do not know on as their `fallback`).
      panel('conversation.row-body', { id: 'agenda-message', order: 30 }),
      // The ferrets waiting on the owner, under the nav entries (S4): device-level, in the column and the rail.
      panel('nav', { id: 'needs-you', order: 10 }),
      // What waits on the owner, as lines of a computer's first page (`docs/home-page.md`): one per ferret that asks, then the machine's own.
      panel('home.needs', { id: 'home-needs', order: 10 }),
      // Two tabs of a topic's page (Topics'): what waits on the owner, and what happened.
      panel(TOPIC_DECISIONS_SLOT, { id: 'topic-decisions', order: 10 }),
      panel(TOPIC_LOG_SLOT, { id: 'topic-log', order: 10 }),
      // Settings › This device: one Mute per machine, right after Access's Notifications (order 30).
      panel('device.settings', { id: 'notification-mute', order: 31 }),
    ],
  },
});

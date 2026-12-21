/**
 * THE SLOT AGENDA OFFERS (§5.2: plugin screens offer their own, named `<plugin>.<name>`; lead decision Q9).
 *
 * The ask page (and the Agenda page's open card) draws, under the ask, that ferret's conversation and composer, as
 * today's ask page did. Those are Conversation's, and Agenda must not know how they are drawn or read: the page OFFERS
 * this slot and mounts whatever panel an installed plugin contributes to it. Conversation contributes the panel;
 * neither half imports the other — the slot name and the props below are the whole agreement, so a daemon without
 * Conversation shows the ask with nothing under it.
 *
 * The props are plain data (no framework type: this is a contract). The page hands them to the slot with the shell's
 * `PanelSlot`, its `subject` being the ferret; a contributing panel reads them from its props.
 */

/** Under an open ask: its ferret's conversation and composer. */
export const AGENDA_CONVERSATION_SLOT = 'agenda.conversation' as const;

/** Under the Agenda page's header: a line about the whole page (Access: "Notifications are off for this machine"). */
export const AGENDA_BANNER_SLOT = 'agenda.banner' as const;

/** What the slot's page hands its panels, besides the shell's `subject` (the ferret). */
export interface AgendaConversationSlotProps {
  /** The ferret whose conversation it is. */
  readonly ferret: string;
  /** The ask open above it (`A3`): what a message typed there is about. */
  readonly ask: string;
  /**
   * Told when a message about the ask was accepted (what the owner wrote, the id it was queued under, what the
   * transport made of it): the page marks the Inbox item replied. Absent: nobody is told.
   */
  readonly onReplied?: (sent: {
    readonly words: string;
    readonly sendId?: string | undefined;
    readonly disposition?: string | undefined;
  }) => void;
  /** The words of a reply the owner took back (Undo): they go into the ask's box once, then `onRestored` fires. */
  readonly restore?: string;
  readonly onRestored?: () => void;
  /**
   * The ask is a form card: Send answers THE FORM (the picks on the card and the words in the box as one answer, through
   * the Agenda's answer route) instead of chatting. Absent: Send is a reply to the ask, as for any other ask.
   */
  readonly answerForm?: () => void;
  /** A count the page bumps when a pick on the open form changes, so a "nothing to send" line goes away with it. */
  readonly formChanges?: number;
}

/** A narrowing for a contributing panel: the props are untyped at the shell, so the panel checks what it reads. */
export function isAgendaConversationSlotProps(props: unknown): props is AgendaConversationSlotProps {
  if (typeof props !== 'object' || props === null) return false;
  const candidate = props as Record<string, unknown>;
  return typeof candidate.ferret === 'string' && typeof candidate.ask === 'string';
}

// ─── the topic page (Work E16) ─────────────────────────────────────────────────────────────────────────────────

/**
 * The topic page's tabs and lines that other plugins fill (`/topic/:topic`). A topic HOLDS tasks, and the tasks and the watches on
 * them are Board's and Loops': the page offers a slot for each and mounts whatever panel an installed plugin contributes, so a
 * machine without Board shows the topic with its Tasks tab saying nothing is there. The slot's `subject` is the topic's ask id.
 */
/** The Tasks tab: the topic's tasks in the nine Work lanes (Board). */
export const AGENDA_TOPIC_TASKS_SLOT = 'agenda.topic-tasks' as const;
/** The Watches tab: the watches running on the topic's tasks, each with its quiet count and last check (Loops). */
export const AGENDA_TOPIC_WATCHES_SLOT = 'agenda.topic-watches' as const;
/** The header's health line: On track, At risk or Off track, from the topic's tasks (Board). */
export const AGENDA_TOPIC_HEALTH_SLOT = 'agenda.topic-health' as const;
/** The Log tab's checks: the recent checks of the watches on the topic's tasks, newest first (Loops). */
export const AGENDA_TOPIC_CHECKS_SLOT = 'agenda.topic-checks' as const;

/** Every slot Agenda's pages offer, in one list a test can pair against the panels other plugins contribute. */
export const AGENDA_SLOTS = [
  AGENDA_CONVERSATION_SLOT,
  AGENDA_BANNER_SLOT,
  AGENDA_TOPIC_TASKS_SLOT,
  AGENDA_TOPIC_WATCHES_SLOT,
  AGENDA_TOPIC_HEALTH_SLOT,
  AGENDA_TOPIC_CHECKS_SLOT,
] as const;
export type AgendaSlot = (typeof AGENDA_SLOTS)[number];

/** What the topic page hands the panels in its slots, besides the shell's `subject` (the topic's ask id). */
export interface AgendaTopicSlotProps {
  /** The topic's ask id (`A12`): the same text as the slot's `subject`. */
  readonly topic: string;
}

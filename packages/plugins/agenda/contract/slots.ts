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
  /** Its short title: the chip on the message box says the reply goes to it, and can be taken off. */
  readonly topic?: string;
  /**
   * Told when a message typed there was accepted (what the owner wrote, the id it was queued under, what the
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
  /**
   * Told whether the message box can take words now (a stopped, unread or moved ferret takes none), at first and on every change: the page
   * draws a box of its own for an answer in words only while it cannot.
   */
  readonly onUsable?: (usable: boolean) => void;
  /** Told the words in the box, at first and on every change (a restored draft too): a quoted part makes them a question, not an answer. */
  readonly onDraft?: (words: string) => void;
  /** A count the page bumps when a part of the ask is asked about: a chip that was taken off is back, so the question names the ask. */
  readonly asked?: number;
  /**
   * Who gets an answer pressed on the ask: this ferret (that starts it again when it has ended) or the plugin that raised it (what it does then is
   * the plugin's). Absent: the ask has no button to press. The panel says no more than this of a ferret that has ended.
   */
  readonly answersGoTo?: 'ferret' | 'plugin';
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

/**
 * A line on a Decisions row of the topic page: the control a plugin adds for the agenda it is about (Board: the spec gate's version and
 * its Approve, in place). The `subject` is the agenda id; the props are {@link AgendaDecisionSlotProps}. A machine with no panel
 * here shows the row with the agenda's own buttons only.
 */
export const AGENDA_DECISION_ACTION_SLOT = 'agenda.decision-action' as const;

/**
 * The spec or the cards of a task an item shows by reference (a `from-work` tab of an item). Reserved here in the contract round of the item page;
 * nobody fills it yet, Board does later. The `subject` is the item's ask id; the props are {@link AgendaItemWorkSlotProps}. A machine with no
 * panel here shows the one line the plain version carries ("See the spec of &F12").
 */
export const AGENDA_ITEM_WORK_SLOT = 'agenda.item-work' as const;

/** Every slot Agenda's pages offer, in one list a test can pair against the panels other plugins contribute. */
export const AGENDA_SLOTS = [
  AGENDA_CONVERSATION_SLOT,
  AGENDA_BANNER_SLOT,
  AGENDA_TOPIC_TASKS_SLOT,
  AGENDA_TOPIC_WATCHES_SLOT,
  AGENDA_TOPIC_HEALTH_SLOT,
  AGENDA_TOPIC_CHECKS_SLOT,
  AGENDA_DECISION_ACTION_SLOT,
  AGENDA_ITEM_WORK_SLOT,
] as const;
export type AgendaSlot = (typeof AGENDA_SLOTS)[number];

/** What the topic page hands the panels in its slots, besides the shell's `subject` (the topic's ask id). */
export interface AgendaTopicSlotProps {
  /** The topic's ask id (`A12`): the same text as the slot's `subject`. */
  readonly topic: string;
}

/** What a Decisions row hands the panels in {@link AGENDA_DECISION_ACTION_SLOT}, besides the shell's `subject` (the agenda's id). */
export interface AgendaDecisionSlotProps {
  /** The agenda's id (`A12`): the same text as the slot's `subject`. */
  readonly agenda: string;
  /** The topic the row is on. */
  readonly topic: string;
  /** The tasks the agenda is about (its links), such as `F12`. A panel with nothing to say about them draws nothing. */
  readonly tasks: readonly string[];
  /** Changes whenever the topic did: what a panel read is read again on it. */
  readonly stamp: string;
  /**
   * The ids of the agenda's own options this panel answers itself (its button replaces them), in full each time; an empty list gives them
   * back. The row draws the rest. A panel that stops answering for them says so, so the owner never loses the way to answer.
   */
  readonly claim: (optionIds: readonly string[]) => void;
  /** The panel did what it came for (a yes was taken): the topic is read again and the row goes when the agenda closed. */
  readonly onDone: () => void;
  /**
   * Tells the Decisions TAB (not the row) what happened to a press, keyed to this agenda and the task: the sentence of a refusal, or `null`
   * when a new press starts or it went through. The tab keeps it, so a refusal that comes back after a live refresh took the row away is
   * still read (the panel is gone by then; the tab is not).
   */
  readonly outcome: (task: string, sentence: string | null) => void;
}

/** What an item's `from-work` tab hands the panels in {@link AGENDA_ITEM_WORK_SLOT}, besides the shell's `subject` (the item's ask id). */
export interface AgendaItemWorkSlotProps {
  /** The item's ask id (`A12`): the same text as the slot's `subject`. */
  readonly item: string;
  /** The task whose spec or cards are shown, such as `F12`. */
  readonly task: string;
  /** What of the task is shown. */
  readonly kind: 'spec' | 'cards';
  /** Changes whenever the item did: what a panel read is read again on it. */
  readonly stamp: string;
}

/** A narrowing for a panel in {@link AGENDA_ITEM_WORK_SLOT}: the props are untyped at the shell, so the panel checks what it reads. */
export function isAgendaItemWorkSlotProps(props: unknown): props is AgendaItemWorkSlotProps {
  if (typeof props !== 'object' || props === null) return false;
  const candidate = props as Record<string, unknown>;
  return (
    typeof candidate.item === 'string' &&
    typeof candidate.task === 'string' &&
    (candidate.kind === 'spec' || candidate.kind === 'cards') &&
    typeof candidate.stamp === 'string'
  );
}

/** A narrowing for a contributing panel: the props are untyped at the shell, so the panel checks what it reads. */
export function isAgendaDecisionSlotProps(props: unknown): props is AgendaDecisionSlotProps {
  if (typeof props !== 'object' || props === null) return false;
  const candidate = props as Record<string, unknown>;
  return (
    typeof candidate.agenda === 'string' &&
    Array.isArray(candidate.tasks) &&
    typeof candidate.claim === 'function' &&
    typeof candidate.onDone === 'function' &&
    typeof candidate.outcome === 'function'
  );
}

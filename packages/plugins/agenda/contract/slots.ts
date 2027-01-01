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

import type { ReplyItem } from '@ferretry/core-asks/contract/v2';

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
  /** Its short title: what the words in the message box answer, for a screen reader. */
  readonly topic?: string;
  /**
   * Told at the press, once a message typed there stands in the chat (whatever the connection does): the page says what it did to the item.
   * Absent: nobody is told.
   */
  readonly onReplied?: () => void;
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
   * What the item's own fields hold (a form's answers, a to-do's ticks): with anything in them the arrow of the message box is awake over an empty
   * box too, and one press sends fields and words. `before`: only what an earlier round left there, so Enter in an empty box sends nothing.
   * Absent: the item has no fields.
   */
  readonly fields?: 'empty' | 'before' | 'filled';
  /** What the empty box says in grey in place of its own line: what its Send takes along ("Sends your 3 answers"), or what it asks for. */
  readonly says?: string;
  /**
   * Told whether the message box can take words now (an unread or moved ferret takes none; a stopped one is started by them), at first and on every change: the page
   * draws a box of its own for an answer in words only while it cannot.
   */
  readonly onUsable?: (usable: boolean) => void;
  /** Told the words in the box, at first and on every change (a restored draft too): a quoted part makes them a question, not an answer. */
  readonly onDraft?: (words: string) => void;
  /**
   * The ask as it stands on the screen, with its question and all its choices: a message typed there that is no answer carries it to the ferret.
   * `needsPress`: only a press can allow what it asks, and the message says so. Absent while it is not read.
   */
  readonly about?: { readonly item: ReplyItem; readonly needsPress?: boolean };
  /** The most letters Send's answer holds: longer words go as a message about the item. Absent: they are Send's all the same. */
  readonly most?: number;
  /**
   * Who gets an answer pressed on the ask: this ferret (that starts it again when it has ended) or the plugin that raised it (what it does then is
   * the plugin's). Absent: the ask has no button to press. The line over the box of a ferret that has ended promises a start by it.
   */
  readonly answersGoTo?: 'ferret' | 'plugin';
  /** The ask is closed: nothing is answered any more, so the box says "Reply to <ferret>" and not "Answer this item". Absent: the ask is open. */
  readonly closed?: true;
  /** The tasks the ask is about (`F12`), for what is said over the box of a ferret that does not run. Absent or empty: it is about none. */
  readonly tasks?: readonly string[] | undefined;
  /** The ask is the owner's yes to a plan of its one task: what the yes does to a ferret that does not run is the Board's to say, beside the box. */
  readonly yes?: true;
}

/** A narrowing for a contributing panel: the props are untyped at the shell, so the panel checks what it reads. */
export function isAgendaConversationSlotProps(props: unknown): props is AgendaConversationSlotProps {
  if (typeof props !== 'object' || props === null) return false;
  const candidate = props as Record<string, unknown>;
  return typeof candidate.ferret === 'string' && typeof candidate.ask === 'string';
}

// ─── on a topic's page and an item's page ──────────────────────────────────────────────────────────────────────

/**
 * A line on a Decisions row of the topic page: the control a plugin adds for the agenda it is about (Board: the spec gate's version and
 * its Approve, in place). The `subject` is the agenda id; the props are {@link AgendaDecisionSlotProps}. A machine with no panel
 * here shows the row with the agenda's own buttons only.
 */
export const AGENDA_DECISION_ACTION_SLOT = 'agenda.decision-action' as const;

/**
 * A document (design, spec, plans, discovery, result) or the cards of a task an item shows by reference (a `from-work` tab of an item). Board fills it. The `subject` is the item's ask id; the props are {@link AgendaItemWorkSlotProps}. A machine with no
 * panel here shows the one line the plain version carries ("See the spec of &F12").
 */
export const AGENDA_ITEM_WORK_SLOT = 'agenda.item-work' as const;

/**
 * A small section of notes under the facts at the head of an item's page (who it is from, how it stands): any plugin may say a short thing
 * about the item there. Offered on an item a ferret asks for itself, never on one Ferretry asks (a permission, a merge, a Request): a note may
 * hold a ferret's words. The `subject` is the item's ask id and the props are `{ stamp, ferret }`, which changes whenever the item did. Nothing is
 * drawn where no plugin fills it.
 */
export const AGENDA_ITEM_NOTES_SLOT = 'agenda.item-notes' as const;

/** Every slot Agenda's pages offer but the page of a topic inside an item (`ITEM_TOPIC_PAGE_SLOT`, `topic-slots.ts`), in one list a test can pair against the panels other plugins contribute. */
export const AGENDA_SLOTS = [
  AGENDA_CONVERSATION_SLOT,
  AGENDA_BANNER_SLOT,
  AGENDA_DECISION_ACTION_SLOT,
  AGENDA_ITEM_WORK_SLOT,
  AGENDA_ITEM_NOTES_SLOT,
] as const;
export type AgendaSlot = (typeof AGENDA_SLOTS)[number];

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

/**
 * What a task may have to read, in the order it is written: an item about the task shows each that is there. `from-discovery` is the answer of the
 * Discovery the task came from, with what the task changes.
 */
export const TASK_DOCUMENTS = ['from-discovery', 'discovery', 'design', 'spec', 'plans'] as const;
export type TaskDocument = (typeof TASK_DOCUMENTS)[number];
/** One the task has, by the name its tab gets. */
export interface TaskDocumentNamed {
  readonly kind: TaskDocument;
  readonly name: string;
  /** The task it is read from, where that is another one: a task that came from a Discovery shows what was designed there. */
  readonly task?: string;
}

/** What an item's `from-work` tab hands the panels in {@link AGENDA_ITEM_WORK_SLOT}, besides the shell's `subject` (the item's ask id). */
export interface AgendaItemWorkSlotProps {
  /** The item's ask id (`A12`): the same text as the slot's `subject`. */
  readonly item: string;
  /** The task whose spec or cards are shown, such as `F12`. */
  readonly task: string;
  /** What of the task is shown. `documents` shows nothing: the panel only tells which documents the task has (`onDocuments`). */
  readonly kind: TaskDocument | 'result' | 'cards' | 'documents';
  /**
   * Told which documents the task has, in the order they are read, whenever that moves: each stands as a tab of the item, by itself. `null`: the
   * task cannot be read here, so the item names none.
   */
  readonly onDocuments?: (documents: readonly TaskDocumentNamed[] | null) => void;
  /** Changes whenever the item did: what a panel read is read again on it. */
  readonly stamp: string;
  /**
   * Who says the yes to a spec that waits for one: the panel's own Approve (`here`, and when left out), or the item (`host`): its buttons ARE the
   * approval, so the panel draws no button and no word about it.
   */
  readonly approve?: 'here' | 'host';
  /**
   * Told what the panel shows of a spec whenever that moves: `version` is the text ON SCREEN, `newest` the one the board holds (higher while the
   * reader has not opened it) and `canApprove` whether this caller's yes to the version on screen would be taken. `null`: there is no spec to show.
   */
  readonly onSpec?: (seen: SpecSeen | null) => void;
  /** The item's own buttons, which stand under the panel, are the yes to THIS document: the panel says what that yes starts. */
  readonly answers?: boolean;
}

/** The spec a panel in {@link AGENDA_ITEM_WORK_SLOT} has on screen. */
export interface SpecSeen {
  readonly task: string;
  readonly version: number;
  readonly newest: number;
  readonly canApprove: boolean;
  /** Whether every sign of the version on screen stands there: the item's Approve waits for it. */
  readonly whole: boolean;
  /** This device had the end of that very text in sight before, on its task's page or here: then nobody is asked to read it again. */
  readonly read?: boolean | undefined;
  /** The item says that the end came into sight. */
  readonly onEnd?: (() => void) | undefined;
  /** The open item on the owner's agenda that asks for this yes (`A12`), as the board has it; absent when none does. */
  readonly asks?: string | undefined;
}

const ITEM_WORK_KINDS: readonly unknown[] = [...TASK_DOCUMENTS, 'result', 'cards', 'documents'];

/** A narrowing for a panel in {@link AGENDA_ITEM_WORK_SLOT}: the props are untyped at the shell, so the panel checks what it reads. */
export function isAgendaItemWorkSlotProps(props: unknown): props is AgendaItemWorkSlotProps {
  if (typeof props !== 'object' || props === null) return false;
  const candidate = props as Record<string, unknown>;
  return (
    typeof candidate.item === 'string' &&
    typeof candidate.task === 'string' &&
    ITEM_WORK_KINDS.includes(candidate.kind) &&
    typeof candidate.stamp === 'string' &&
    (candidate.approve === undefined || candidate.approve === 'here' || candidate.approve === 'host') &&
    (candidate.onSpec === undefined || typeof candidate.onSpec === 'function') &&
    (candidate.answers === undefined || typeof candidate.answers === 'boolean') &&
    (candidate.onDocuments === undefined || typeof candidate.onDocuments === 'function')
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

/**
 * THE SHARED ACTIONS CONVERSATION PROVIDES (§5.2, S15; `@ferretry/app`'s `useAppHook`, Conversation's `shell.hooks`).
 *
 * Most app hooks are named by the plugin that READS them (Agenda offers `agenda.card-answer`; Board gives it). A shared
 * action is the other way round: ONE provider, MANY callers. The provider names it `<provider>.<action>` here, in its
 * own contract, and any half that imports this contract reads it with `useAppHook(daemon, 'conversation.add-to-chat')`.
 * No half needs another half's code: the name and the shape are the whole agreement.
 *
 * The action runs over the PROVIDER's client, on the daemon the caller names, under that daemon's authority as every app
 * hook does; the shell adds no authority of its own. With Conversation absent, paused on that daemon or provided twice,
 * the caller draws without the action.
 *
 * Plain data and functions (this is a contract: no framework type). The check refuses a name whose `<provider>` prefix
 * is not the plugin that provides it (`scripts/validate/app-hooks.ts`).
 */

import { CONVERSATION_REFERENCE_PROOF_HOOKS } from './reference-proof.ts';
import type { ConversationAboveComposerProps } from './slots.ts';

/** Add a proved reference to a ferret's message box. */
export const CONVERSATION_ADD_TO_CHAT_HOOK = 'conversation.add-to-chat' as const;

/** What happened, honestly (the same words `composer/composer-references.ts` has always used). */
export type AddToChatOutcome = 'added' | 'duplicate' | 'no-composer' | 'rejected';

export interface AddToChatResult {
  readonly outcome: AddToChatOutcome;
  /** The sentence a surface shows after the action: the same words for every caller. */
  readonly message: string;
}

/** `conversation.add-to-chat`: put `reference` (a canonical token such as `&F12`) in the message box of `ferret`. */
export interface ConversationAddToChat {
  readonly add: (ferret: string, reference: string) => AddToChatResult;
}

/**
 * One message of the owner's that is still on THIS device, not yet on the machine. Only what a surface needs to say
 * "Saved on this device" (or "Not sent") beside the owner's words: no files, no draft-clearing data.
 */
export interface DeviceOutboxEntry {
  /** The send's id, the same one the daemon's queue and ledger use once it arrives. */
  readonly id: string;
  readonly ferretId: string;
  readonly message: string;
  /** The Agenda items the message is about (`!A3` and the like), apart from the words. */
  readonly references: readonly string[];
  /** When the owner sent it (an ISO instant). */
  readonly createdAt: string;
  /** Why it still waits, in plain words; absent before the first attempt. */
  readonly reason?: string;
  /** The machine answered "no" (not "I can't be reached"): the owner must edit or cancel it in the chat. */
  readonly refused?: true;
  /**
   * Where the message is: a request is out (`sending`), nothing could be sent yet (`waiting`), or the machine accepted it
   * and this device keeps the row until the machine's own record has it (`sent`). Absent where a provider does not say.
   */
  readonly phase?: 'sending' | 'waiting' | 'sent';
}

/**
 * Add to chat's sibling: `conversation.device-outbox`, this device's unsent owner messages for one ferret, READ ONLY.
 *
 * Read it with `useAppHook(daemon, CONVERSATION_DEVICE_OUTBOX_HOOK, 'conversation')`. Nothing can be edited, cancelled
 * or sent through it, and only the fields of {@link DeviceOutboxEntry} cross: the owner's own words, on the device that
 * already holds them. It is a named hook and not the above-composer slot because that slot never carries the outbox
 * (`contract/slots.ts`: no outbox or device-only row).
 */
export const CONVERSATION_DEVICE_OUTBOX_HOOK = 'conversation.device-outbox' as const;

export interface ConversationDeviceOutbox {
  /** Calls `listener` when any entry changes. Returns how to stop. */
  readonly subscribe: (listener: () => void) => () => void;
  /**
   * This device's messages to `ferret` that have not reached the machine, plus the ones the machine accepted (`phase:
   * 'sent'`) and this device still shows until the machine's own record has them; oldest first; the same array until it changes.
   */
  readonly entries: (ferret: string) => readonly DeviceOutboxEntry[];
}

/**
 * `conversation.enqueue-send`: put one message to a ferret in THIS device's durable outbox, so it is sent exactly once even if
 * the page reloads or the machine cannot be reached right now. Voice mode's phone fallback is the first caller (Voice, V-5): the
 * words it heard on this phone must not be lost or doubled.
 *
 * What an implementation MUST do (agreed with the Conversation lane; the Voice side relies on both):
 *   1. REUSE the existing outbox writer of `composer/instant-send.ts` (PR 2777). There is one writer and one outbox: this hook
 *      is a second door to it, never a second outbox path, so a message queued here is retried, shown ("Saved on this device")
 *      and cleared exactly as a typed one is.
 *   2. The caller's `sendId` is the dedup key END TO END: the outbox stores it, every retry and every reload sends it again
 *      unchanged, and the machine's send ledger drops a repeat. Queueing the same `sendId` twice is one message.
 *      A send without `fleet.use` is refused exactly as a typed send is (`{ refused }`, nothing queued).
 *
 * V-0 declares the hook and provides a stub that refuses with "not built"; V-5 replaces the stub.
 */
export const CONVERSATION_ENQUEUE_SEND_HOOK = 'conversation.enqueue-send' as const;

/** What queueing a message answers: it is in the outbox (`queued`), or the reason it was not (`refused`, a plain sentence). */
export type EnqueueSendResult = { readonly queued: true } | { readonly refused: string };

export interface ConversationEnqueueSend {
  readonly enqueueSend: (ferretId: string, text: string, sendId: string) => Promise<EnqueueSendResult>;
}

/**
 * `conversation.interrupt-turn`: stop the turn a ferret is in the middle of, now, with no message to send (the route behind the
 * actions menu's "Interrupt turn": Claude Code is interrupted, Codex's turn is interrupted). Voice mode's "speech always wins"
 * is the first caller: a person who starts talking while the ferret works stops it, and their words follow as the next turn.
 * Runs over Conversation's client on the caller's daemon, so the daemon's own grant (`fleet.use`) decides, as for the menu.
 * `cause: 'speech-wins'` says the stop is that machine rule, not a person's choice: only then may the daemon press Enter on
 * the words Claude Code rewinds into the box when it cancels the turn. A stop without it is a person's, and what it rewinds
 * stays as their draft.
 */
export const CONVERSATION_INTERRUPT_TURN_HOOK = 'conversation.interrupt-turn' as const;

/** What stopping a turn answers: it was asked for (`interrupted`), or why not (`refused`, a plain sentence). */
export type InterruptTurnResult = { readonly interrupted: true } | { readonly refused: string };

export interface ConversationInterruptTurn {
  readonly interruptTurn: (ferretId: string, cause?: 'speech-wins') => Promise<InterruptTurnResult>;
}

/**
 * `conversation.follow-ferret`: one ferret's chat followed with NO page open, as the facts `conversation.above-composer`
 * is handed (the same redacted rows, turn and needs-input; no sends). Voice mode is the caller: a call goes on while the
 * owner is on another page, and the ferret's replies are still read aloud from these. Runs over Conversation's client on
 * the caller's daemon, so the daemon's own grant decides what may be read, exactly as for the chat screen.
 */
export const CONVERSATION_FOLLOW_FERRET_HOOK = 'conversation.follow-ferret' as const;

export interface ConversationFollowFerret {
  /**
   * Calls `listener` with each new reading, never before the transcript has been read once. `gone` is called once if the
   * ferret goes away (removed, or no longer found). Returns how to stop.
   */
  readonly follow: (
    ferretId: string,
    listener: (chat: ConversationAboveComposerProps) => void,
    gone?: () => void,
  ) => () => void;
}

/**
 * `conversation.keep-words`: put words at the END of a ferret's own unsent words, whether or not its box is drawn yet. The
 * box of a chat that is only now opening may read its saved draft a moment AFTER it is drawn; the words are remembered until
 * the box has had its answer, so neither the person's half-written message nor the words is lost. Never sends. Plain
 * words only (no files); the caller names the ferret, the shell names the machine.
 */
export const CONVERSATION_KEEP_WORDS_HOOK = 'conversation.keep-words' as const;

export interface ConversationKeepWords {
  readonly keep: (ferret: string, words: string) => void;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/**
 * THE APP HOOKS CONVERSATION OFFERS (§5.2): names for the work search's rows. A search hit carries only a card's project
 * id (a UUID) and an ask's ferret id, neither of which a reader can use. The names are Projects' (the board projects)
 * and the callsigns are Ferrets'; neither half imports the other, so Conversation OFFERS the hooks below and the plugin
 * that holds each list PROVIDES it, over its own client on one daemon. The name and the shape are the whole agreement.
 *
 * Each provider reads its list ONCE per daemon, when the bar first asks, and keeps it: a listing never fetches. Only
 * names and callsigns pass, nothing else of a project or a ferret.
 *
 * FAIL CLOSED. With no provider (not installed, not allowed on that daemon, two plugins giving the name, a list that
 * could not be read), the row draws as it does without one: the project's id is left out and no owner is named.
 */

/** Project id to project name, for labelling the cards a search finds. Provided by Projects. */
export const CONVERSATION_WORK_PROJECT_NAMES_HOOK = 'conversation.work-project-names' as const;
/**
 * Project handle (the current one, or an old one it kept) to project id, so a `+handle` typed in the work search narrows it to that
 * project's cards without Conversation knowing Projects. Same shape as the name lists: read once, kept. Provided by Projects.
 */
export const CONVERSATION_WORK_PROJECT_HANDLES_HOOK = 'conversation.work-project-handles' as const;
/** Ferret id to the ferret's callsign, for naming whose ask a search found. Provided by Ferrets. */
export const CONVERSATION_ASK_OWNERS_HOOK = 'conversation.ask-owners' as const;

/** A list a provider read once and keeps, by id. */
export interface ConversationNameList {
  /**
   * Calls `listener` when the list arrives. Returns how to stop. A list is read once, so it has one thing to say: it
   * lets go of every listener once it has said it (or has failed), and a listener added after that is never kept.
   */
  readonly subscribe: (listener: () => void) => () => void;
  /**
   * Whether the one read is over, landed or failed: the list never speaks again, so there is nothing to listen for and
   * a listener would be kept for nothing. Cheap, and it does not start the read.
   */
  readonly settled: () => boolean;
  /**
   * The names read so far, the same map until it changes. The first call starts the one read of the daemon's list, so
   * a machine whose search is never opened is never asked; until it arrives (or when it failed) the map is empty.
   */
  readonly names: () => ReadonlyMap<string, string>;
}

/** `conversation.work-project-names`: project id to name, the Unfiled board included. */
export type ConversationWorkProjectNames = ConversationNameList;
/** `conversation.ask-owners`: ferret id to callsign. */
export type ConversationAskOwners = ConversationNameList;

/** Whether a provided value has the shape of a {@link ConversationNameList}. */
export const isConversationNameList = (value: unknown): value is ConversationNameList =>
  isRecord(value) &&
  typeof value.subscribe === 'function' &&
  typeof value.settled === 'function' &&
  typeof value.names === 'function';

/**
 * `conversation.reading-mark`: which words of a spoken line the reply voice has said, READ ONLY. A spoken line (`<voice>` in a
 * reply, `voice-tag.ts`) draws the words said at full strength and the rest dimmer, so a reader sees where the voice is. The voice
 * (Voice's half) provides it; with none, or nothing being read, a line is drawn plain.
 *
 * Only the words of the caption being read and how far the voice got cross: the caption's own text is how a line knows it is the
 * one being read (white space folded), so no row id or message crosses and nothing is kept.
 */
export const CONVERSATION_READING_MARK_HOOK = 'conversation.reading-mark' as const;

/** The caption being read and the end of the last word said (`charEnd`, an offset into the caption's text, white space folded). */
export interface ReadingMark {
  readonly text: string;
  readonly charEnd: number;
}

export interface ConversationReadingMark {
  /** Calls `listener` when the mark changes. Returns how to stop. */
  readonly subscribe: (listener: () => void) => () => void;
  /** The mark now, or `null` when nothing is being read; the same object until it changes. */
  readonly current: () => ReadingMark | null;
}

/** Whether a provided value has the shape of a {@link ConversationReadingMark}. */
export const isConversationReadingMark = (value: unknown): value is ConversationReadingMark =>
  isRecord(value) && typeof value.subscribe === 'function' && typeof value.current === 'function';

/**
 * `conversation.device-replies`: the owner's answers on agenda items that THIS DEVICE holds, as the messages they will be in the ferret's chat, from
 * the press on (Kirin, 2026-12-29: "why does it take time to show up on the chat as a reply?"). The half that keeps them (Agenda) provides it over
 * its own outbox; the chat draws each under the id the machine will send it as, until the machine's own row is there. With no provider the chat
 * shows an answer when the machine does, as before.
 */
export const CONVERSATION_DEVICE_REPLIES_HOOK = 'conversation.device-replies' as const;

/** One answer of this device, as the message its ferret gets. */
export interface DeviceReply {
  /** This answer alone: what {@link ConversationDeviceReplies.confirm} and `held` name. */
  readonly key: string;
  /** The send's id at the machine. It says which question was answered: another device's answer to the same one has the same id. */
  readonly id: string;
  readonly ferretId: string;
  /** The very words the ferret is told. */
  readonly message: string;
  /** When the owner gave it (an ISO instant). */
  readonly createdAt: string;
  /**
   * A request is out, or nobody knows how it ended (`sending`); nothing could leave yet (`waiting`); the machine took THIS answer and its own row
   * is on the way (`sent`).
   */
  readonly phase: 'sending' | 'waiting' | 'sent';
  /** The machine said no, in its words: it is not sent again. */
  readonly refused?: string;
  /** The machine took it long ago and no chat looked since: it is drawn only while the machine still holds it. */
  readonly old?: true;
  /** The machine held it and no longer does: without a record of it there, it is over. */
  readonly wasHeld?: true;
  /** Its id is made of who gave it, and the machine may know this device by another name by now: a row there that says the same may be it. */
  readonly byGiver?: true;
}

export interface ConversationDeviceReplies {
  /** Calls `listener` when a reply to `ferret` changes. Returns how to stop. A chat that listens is a chat that looks: see `held`. */
  readonly subscribe: (ferret: string, listener: () => void) => () => void;
  /** The replies to `ferret`, oldest first; the same array until one changes. */
  readonly entries: (ferret: string) => readonly DeviceReply[];
  /** The chat shows the machine's own row of these: they may go. What still goes out stays. */
  readonly confirm: (ferret: string, keys: readonly string[]) => void;
  /** The machine holds these and will type them later (a busy ferret): every other `sent` one goes when no row of it comes for a while. */
  readonly held: (ferret: string, keys: readonly string[]) => void;
}

/** Whether a provided value has the shape of a {@link ConversationDeviceReplies}. */
export const isConversationDeviceReplies = (value: unknown): value is ConversationDeviceReplies =>
  isRecord(value) &&
  typeof value.subscribe === 'function' &&
  typeof value.entries === 'function' &&
  typeof value.confirm === 'function' &&
  typeof value.held === 'function';

/**
 * THE DECLARATION: every app hook Conversation offers, with the narrowing that says a provided value has its shape. The
 * `app-hooks` check pairs it with what the compiled-in halves provide.
 */
export const CONVERSATION_APP_HOOKS = {
  [CONVERSATION_WORK_PROJECT_NAMES_HOOK]: isConversationNameList,
  [CONVERSATION_WORK_PROJECT_HANDLES_HOOK]: isConversationNameList,
  [CONVERSATION_ASK_OWNERS_HOOK]: isConversationNameList,
  [CONVERSATION_READING_MARK_HOOK]: isConversationReadingMark,
  [CONVERSATION_DEVICE_REPLIES_HOOK]: isConversationDeviceReplies,
  // One name per reference kind (`reference-proof.ts`): the proof of a `+project`, `&task`, … token, given by its owner.
  ...CONVERSATION_REFERENCE_PROOF_HOOKS,
} as const;

/** The hooks Conversation provides, by name, each with the narrowing that says a value has the hook's shape. */
export const CONVERSATION_PROVIDED_APP_HOOKS = {
  [CONVERSATION_ADD_TO_CHAT_HOOK]: (value: unknown): value is ConversationAddToChat =>
    isRecord(value) && typeof value.add === 'function',
  [CONVERSATION_KEEP_WORDS_HOOK]: (value: unknown): value is ConversationKeepWords =>
    isRecord(value) && typeof value.keep === 'function',
  [CONVERSATION_DEVICE_OUTBOX_HOOK]: (value: unknown): value is ConversationDeviceOutbox =>
    isRecord(value) && typeof value.subscribe === 'function' && typeof value.entries === 'function',
  [CONVERSATION_ENQUEUE_SEND_HOOK]: (value: unknown): value is ConversationEnqueueSend =>
    isRecord(value) && typeof value.enqueueSend === 'function',
  [CONVERSATION_INTERRUPT_TURN_HOOK]: (value: unknown): value is ConversationInterruptTurn =>
    isRecord(value) && typeof value.interruptTurn === 'function',
  [CONVERSATION_FOLLOW_FERRET_HOOK]: (value: unknown): value is ConversationFollowFerret =>
    isRecord(value) && typeof value.follow === 'function',
} as const;

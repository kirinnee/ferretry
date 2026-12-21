/**
 * THE ONE RULE FOR "THIS ASK IS A FERRET'S WAIT ON A HARNESS PROMPT". Two plugins raise one for a ferret parked on a
 * permission prompt or one of the harness's own dialogs: Conversation, under `conversation.prompt:p:<kind>:<hash>`, and the
 * Warden's dialog notice, under `f.<ferret>.warden-dialog:<id>`. The harness draws its own card for that wait in the
 * ferret's chat, so a chat surface that also drew either ask would say the same thing twice. The Inbox keeps them. Core never
 * imports the plugins: the keys are the whole agreement, and they are spelled here once, whichever form of the ask a reader
 * holds (the raise key, an item's `sourceRef`, a list row's flag).
 */

/** The two cards the harness draws for a wait: a tool-permission prompt and one of its own dialogs. */
export type HarnessPromptKind = 'permission' | 'dialog';

/** Conversation's key names its kind; the Warden's dialog notice is, by its name, a dialog's. */
const HARNESS_PROMPT_KEY =
  /^(?:conversation\.prompt:p:(?<kind>permission|dialog):|f\.[A-Za-z0-9_-]+\.(?<warden>warden-dialog):)/u;

/**
 * The PROMPT IDENTITY a raise key ends with: the harness's own id of the prompt (the 16-hex digest the card's panel reads from
 * the pane), so a card and an ask name the same wait without sharing a counter. Conversation's key is
 * `conversation.prompt:p:<kind>:<entry hash>:<prompt id>`; the Warden's notice stands under the dialog's id.
 */
const CONVERSATION_PROMPT_ID = /^conversation\.prompt:p:(?:permission|dialog):[^:]+:(?<id>[^:]+)$/u;
const WARDEN_PROMPT_ID = /^f\.[A-Za-z0-9_-]+\.warden-dialog:(?<id>.+)$/u;

/** `standing:<raiser>:<raise key>`: how a daemon's keyed task names its source on an agenda item. */
const STANDING_SOURCE = /^standing:[^:]+:/u;

/** The kind of card a raise key's wait has, or `undefined` when the key is no harness prompt wait's. */
export const harnessPromptKindOfKey = (key: string | null | undefined): HarnessPromptKind | undefined => {
  const groups = HARNESS_PROMPT_KEY.exec(key ?? '')?.groups;
  if (groups === undefined) return undefined;
  return groups['warden'] === undefined ? (groups['kind'] as HarnessPromptKind) : 'dialog';
};

/** Whether a raise key is a harness prompt wait's. */
export const isHarnessPromptKey = (key: string | null | undefined): boolean =>
  harnessPromptKindOfKey(key) !== undefined;

/** The prompt identity a raise key names, or `undefined` for a key with none (or no harness prompt wait's). */
export const harnessPromptIdOfKey = (key: string | null | undefined): string | undefined => {
  if (harnessPromptKindOfKey(key) === undefined) return undefined;
  const groups = (CONVERSATION_PROMPT_ID.exec(key ?? '') ?? WARDEN_PROMPT_ID.exec(key ?? ''))?.groups;
  return groups?.['id'];
};

/**
 * A list row's flags for an ask, only for a wait the DAEMON raised (an agent's ask is never a harness card's):
 * `harnessPrompt: true` (it is one), `harnessPromptKind` (which card its chat draws) and `harnessPromptId` (which prompt).
 */
export const harnessPromptFlag = (
  raisedBy: string,
  raiseKey: string | null | undefined,
):
  | {
      readonly harnessPrompt: true;
      readonly harnessPromptKind: HarnessPromptKind;
      readonly harnessPromptId?: string;
    }
  | Record<never, never> => {
  const kind = raisedBy === 'daemon' ? harnessPromptKindOfKey(raiseKey) : undefined;
  if (kind === undefined) return {};
  const id = harnessPromptIdOfKey(raiseKey);
  return {
    harnessPrompt: true as const,
    harnessPromptKind: kind,
    ...(id === undefined ? {} : { harnessPromptId: id }),
  };
};

/** The kind of card an agenda item's wait has (its `sourceRef` carries the raise key), or `undefined`. */
export const harnessPromptKindOfAsk = (item: {
  readonly sourceRef?: string | null | undefined;
}): HarnessPromptKind | undefined => harnessPromptKindOfKey(item.sourceRef?.replace(STANDING_SOURCE, ''));

/** The prompt identity of an agenda item's wait (its `sourceRef` carries the raise key), or `undefined`. */
export const harnessPromptIdOfAsk = (item: { readonly sourceRef?: string | null | undefined }): string | undefined =>
  harnessPromptIdOfKey(item.sourceRef?.replace(STANDING_SOURCE, ''));

/** Whether an agenda item is a harness prompt wait's card (its `sourceRef` carries the raise key). */
export const isHarnessPromptAsk = (item: { readonly sourceRef?: string | null | undefined }): boolean =>
  harnessPromptKindOfAsk(item) !== undefined;

/** The cards a chat has shown for a ferret: what the app shell's `useHarnessPromptCards` returns. */
export interface ShownHarnessCards {
  shows(kind: string, prompt: string): boolean;
}

/** The wait an ask is, as a chat reads it: the card's kind and the prompt's identity (each absent for an ask that is neither). */
export interface HarnessPromptWait {
  readonly kind: HarnessPromptKind | undefined;
  readonly id: string | undefined;
}

/**
 * THE CHAT'S RULE: a chat surface leaves an ask out only while the harness's card for THAT wait is ACTUALLY SHOWN in this
 * ferret's chat: the card of the ask's kind, drawn for the ask's own prompt. A card for another prompt of the same ferret (the
 * pane moved on and the card's read lags the ask list) hides nothing, nor does a card that is not shown (its plugin off or
 * blocked, the prompt unreadable), nor an ask that names no prompt: each leaves the ask, the only notice the owner has.
 * `wait` is a row's `harnessPromptKind` / `harnessPromptId`, or {@link harnessPromptKindOfAsk} / {@link harnessPromptIdOfAsk}.
 * Asks, being core, imports no plugin: the kind and the identity are the whole agreement.
 */
export const harnessCardShowsAsk = ({ kind, id }: HarnessPromptWait, shown: ShownHarnessCards): boolean =>
  kind !== undefined && id !== undefined && shown.shows(kind, id);

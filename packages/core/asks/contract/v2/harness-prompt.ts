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

/**
 * A list row's flags for an ask, only for a wait the DAEMON raised (an agent's ask is never a harness card's):
 * `harnessPrompt: true` (it is one) and `harnessPromptKind` (which card its chat draws).
 */
export const harnessPromptFlag = (
  raisedBy: string,
  raiseKey: string | null | undefined,
): { readonly harnessPrompt: true; readonly harnessPromptKind: HarnessPromptKind } | Record<never, never> => {
  const kind = raisedBy === 'daemon' ? harnessPromptKindOfKey(raiseKey) : undefined;
  return kind === undefined ? {} : { harnessPrompt: true as const, harnessPromptKind: kind };
};

/** The kind of card an agenda item's wait has (its `sourceRef` carries the raise key), or `undefined`. */
export const harnessPromptKindOfAsk = (item: {
  readonly sourceRef?: string | null | undefined;
}): HarnessPromptKind | undefined => harnessPromptKindOfKey(item.sourceRef?.replace(STANDING_SOURCE, ''));

/** Whether an agenda item is a harness prompt wait's card (its `sourceRef` carries the raise key). */
export const isHarnessPromptAsk = (item: { readonly sourceRef?: string | null | undefined }): boolean =>
  harnessPromptKindOfAsk(item) !== undefined;

/**
 * THE CHAT'S RULE: a chat surface leaves an ask out only while the harness's card for that wait is ACTUALLY SHOWN in this
 * ferret's chat. `kind` is the ask's (a row's `harnessPromptKind`, or {@link harnessPromptKindOfAsk}); `shown` is what the card's
 * plugin reports for the ferret (the app shell's `useHarnessPromptCards`). A card that is not shown (its plugin off or
 * blocked, the prompt unreadable) leaves the ask, the only notice the owner has. Asks, being core, imports no plugin: the
 * kind and the report are the whole agreement.
 */
export const harnessCardShowsAsk = (kind: HarnessPromptKind | undefined, shown: ReadonlySet<string>): boolean =>
  kind !== undefined && shown.has(kind);

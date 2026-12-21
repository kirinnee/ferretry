/**
 * THE ONE RULE FOR "THIS ASK IS A FERRET'S WAIT ON A HARNESS PROMPT". Two plugins raise one for a ferret parked on a
 * permission prompt or one of the harness's own dialogs: Conversation, under `conversation.prompt:p:<kind>:<hash>`, and the
 * Warden's dialog notice, under `f.<ferret>.warden-dialog:<id>`. The harness draws its own card for that wait in the
 * ferret's chat, so a chat surface that also drew either ask would say the same thing twice. The Inbox keeps them. Core never
 * imports the plugins: the keys are the whole agreement, and they are spelled here once, whichever form of the ask a reader
 * holds (the raise key, an item's `sourceRef`, a list row's flag).
 */

const HARNESS_PROMPT_KEY = /^(?:conversation\.prompt:p:(?:permission|dialog):|f\.[A-Za-z0-9_-]+\.warden-dialog:)/u;

/** `standing:<raiser>:<raise key>`: how a daemon's keyed task names its source on an agenda item. */
const STANDING_SOURCE = /^standing:[^:]+:/u;

/** Whether a raise key is a harness prompt wait's. */
export const isHarnessPromptKey = (key: string | null | undefined): boolean => HARNESS_PROMPT_KEY.test(key ?? '');

/** Whether an agenda item is a harness prompt wait's card (its `sourceRef` carries the raise key). */
export const isHarnessPromptAsk = (item: { readonly sourceRef?: string | null | undefined }): boolean =>
  isHarnessPromptKey(item.sourceRef?.replace(STANDING_SOURCE, ''));

/**
 * The plugin that draws the harness's own cards (a permission prompt, a dialog) in a ferret's chat. Only while it is on is a
 * ferret's wait on one of them already shown there, so only then may a chat surface leave that wait's ask out; with it off
 * the ask is the only card the owner has. Given as a string, as every taker of another plugin's name does.
 */
export const HARNESS_CARD_PLUGIN = 'claude-code';

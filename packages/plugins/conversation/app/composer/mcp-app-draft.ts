/**
 * An MCP App's `ui/message` as a DRAFT in the ferret's own message box: appended, labelled with where it came from, and never
 * sent — the person reads it, edits it and presses Send, or throws it away. The composer registry keys a target by BOTH the
 * daemon and the ferret, so words from one ferret's app can only reach that ferret's box.
 */
import { composerQuoteTarget, daemonFerretScope } from '@ferretry/app';

/** The draft with an app's words added under what the person already typed. */
export const composeAppDraft = (draft: string, from: string, text: string): string => {
  const line = `From ${from}: ${text}`;
  return draft.trim() === '' ? line : `${draft.replace(/\s*$/u, '')}\n\n${line}`;
};

/** The port `McpAppPorts.draft` is, for one ferret's chat. With no message box open the words go nowhere (never sent instead). */
export const appDraftToComposer =
  (daemonId: string, ferretId: string) =>
  (draft: { readonly from: string; readonly text: string }): void => {
    const target = composerQuoteTarget(daemonFerretScope({ daemonId }, ferretId));
    if (target === null) return;
    // No focus, no caret move: the person may be typing in the app's frame, and their Enter must not send the app's words.
    target.replaceDraft(composeAppDraft(target.draft(), draft.from, draft.text), {
      focus: false,
      note: `Text from ${draft.from} added. Read it before you send.`,
    });
  };

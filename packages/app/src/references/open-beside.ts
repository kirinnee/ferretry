/**
 * WHAT PRESSING A REFERENCE DOES WHEN THE TEXT IS LAID OVER A CHAT (an agenda item is a sheet over the page it was opened from;
 * D7: "every reference can be pressed everywhere, beside the chat, not away").
 *
 * A thing with no address of its own (a file, a skill, a terminal tab, a browser page) is shown by asking the ferret's WORKSPACE for
 * a tab. That workspace is the page UNDER the sheet, so the tab opened where nobody could see it. This is the one rule that gets it seen:
 *
 * - the sheet stands over the chat of THIS ferret: ask for the tab, then take the sheet away (the chat's own page is under it, with its
 *   draft and its place kept);
 * - the sheet stands over another page: go to this ferret's chat, then ask once it listens;
 * - no sheet, and this ferret's workspace is the page (the chat itself): ask, nothing else;
 * - no sheet, and another page (the topic's page, a task's page): go to this ferret's chat, then ask once it listens.
 *
 * Nothing here knows a kind: the readers hand over WHAT to ask for, and this decides WHEN it is seen.
 */
import { useCallback } from 'react';
import { useOptionalRouter } from '../router/router.tsx';
import { daemonHomeHref } from '../router/routes.ts';
import { useFerretWorkspace } from '../shell/ferret-workspace-actions.tsx';
import { useCloseOverlay, useOverlayOwnChat } from '../shell/overlay-layers.tsx';

/** How long (ms) a press waits for the chat it went to, so that its workspace listens before the tab is asked for. */
export const CHAT_LISTENS_MS = 300;

/** The page of a ferret's chat on a machine. */
export const chatAddress = (daemon: string, ferret: string): string =>
  `${daemonHomeHref(daemon)}/ferrets/${encodeURIComponent(ferret)}/chat`;

export type BesideWay = 'ask-only' | 'ask-then-close' | 'go-then-ask';

/** Pure: which of the three ways a press takes. `own` is `useOverlayOwnChat()`: `computer/ferret` of the chat under the sheet. */
export const besideWay = (input: {
  readonly inSheet: boolean;
  /** This ferret's own workspace is the page this is drawn in (the chat). */
  readonly workspaceHere: boolean;
  readonly own: string | null | undefined;
  readonly daemon: string | undefined;
  readonly ferret: string | undefined;
}): BesideWay =>
  input.daemon === undefined || input.ferret === undefined
    ? 'ask-only'
    : input.inSheet
      ? input.own === `${input.daemon}/${input.ferret}`
        ? 'ask-then-close'
        : 'go-then-ask'
      : input.workspaceHere
        ? 'ask-only'
        : 'go-then-ask';

/** For a reader: `beside(ask)` runs `ask` (which shows the tab) in the way that gets the tab SEEN. */
export function useOpenBeside(daemon: string | undefined, ferret: string | undefined): (ask: () => void) => void {
  const close = useCloseOverlay();
  const own = useOverlayOwnChat();
  const workspace = useFerretWorkspace();
  const workspaceHere = workspace !== null && workspace.ferret === ferret && workspace.daemon === daemon;
  const router = useOptionalRouter();
  const navigate = router?.navigate;
  return useCallback(
    ask => {
      const way = besideWay({ inSheet: close !== undefined, workspaceHere, own, daemon, ferret });
      if (way === 'ask-then-close') {
        ask();
        close?.();
      } else if (way === 'go-then-ask' && daemon !== undefined && ferret !== undefined && navigate !== undefined) {
        navigate(chatAddress(daemon, ferret));
        globalThis.setTimeout(ask, CHAT_LISTENS_MS);
      } else ask();
    },
    [close, own, workspaceHere, daemon, ferret, navigate],
  );
}

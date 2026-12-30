/**
 * WHAT PRESSING A REFERENCE DOES WHEN THE TEXT IS NOT IN THE FERRET'S OWN CHAT (an agenda item is a sheet over the page it was opened from; a
 * topic's page and a task's page are pages of their own; D7: "every reference can be pressed everywhere, beside the chat, not away").
 *
 * A thing with no address of its own (a file, a skill, a terminal tab, a browser page) is shown by asking the ferret's WORKSPACE for a tab, and
 * that workspace is only on screen on the ferret's chat. This is the one rule that gets it SEEN, and it never takes the item away:
 *
 * - this ferret's workspace is the page (the chat itself): ask;
 * - an item sheet over THIS ferret's chat on a window wide enough for the side column: the column stands beside the sheet in sight, so ask,
 *   and the item stays with its words, its picks and its dictation;
 * - anywhere else (a phone, a narrow window, a sheet over another page, a topic's or a task's page): GO to this ferret's chat as a new step of
 *   the history, and ask once its workspace listens, so Back brings the page, and an item with its typed words, back.
 *
 * "Once it listens" is a fact, not a delay: the ask waits for the workspace to say it takes asks (`hasSidePanelListener`), is dropped when
 * another page is opened meanwhile, and after {@link ASK_WAIT_MS} says in one sentence that it did not come, never silently.
 *
 * Nothing here knows a kind: the readers hand over WHAT to ask for, and this decides WHEN it is seen.
 */
import { useCallback } from 'react';
import { useOptionalRouter } from '../router/router.tsx';
import { daemonHomeHref } from '../router/routes.ts';
import { useFerretWorkspace } from '../shell/ferret-workspace-actions.tsx';
import { useCloseOverlay, useOverlayOwnChat } from '../shell/overlay-layers.tsx';
import { hasSidePanelListener } from '../shell/side-panel-request.ts';
import { useLayoutMode } from '../ui/hooks/use-layout-mode.ts';

/** How long (ms) a press waits for the chat it went to, before it says that the tab did not come. */
export const ASK_WAIT_MS = 10_000;
/** How often (ms) the wait looks whether the workspace listens. */
const ASK_POLL_MS = 100;
/** What a press says when the chat did not come in time. */
export const ASK_LATE = 'The chat did not open in time. Press it again.';

/** The page of a ferret's chat on a machine. */
export const chatAddress = (daemon: string, ferret: string): string =>
  `${daemonHomeHref(daemon)}/ferrets/${encodeURIComponent(ferret)}/chat`;

export type BesideWay = 'ask-only' | 'go-then-ask';

/**
 * Pure: an item sheet stands over THIS ferret's own chat on a window with room for the side column, so the column is in sight beside the item
 * and what is shown there leaves the item where it is. `own` is `useOverlayOwnChat()`.
 */
export const sheetBesideOwnChat = (input: {
  readonly own: string | null | undefined;
  readonly roomBeside: boolean;
  readonly daemon: string | undefined;
  readonly ferret: string | undefined;
}): boolean =>
  input.daemon !== undefined &&
  input.ferret !== undefined &&
  input.own === `${input.daemon}/${input.ferret}` &&
  input.roomBeside;

/** For a button inside an item: whether the item stands beside the side column of its own ferret's chat now ({@link sheetBesideOwnChat}). */
export const useSheetBesideOwnChat = (daemon: string | undefined, ferret: string | undefined): boolean =>
  sheetBesideOwnChat({ own: useOverlayOwnChat(), roomBeside: useLayoutMode() !== 'drawer', daemon, ferret });

/** Pure: which way a press takes. `own` is `useOverlayOwnChat()`: `computer/ferret` of the chat under a sheet, null over another page, undefined outside a sheet. */
export const besideWay = (input: {
  readonly inSheet: boolean;
  /** This ferret's own workspace is the page this is drawn in (the chat). */
  readonly workspaceHere: boolean;
  /** The window has room for the side column beside a sheet (not a phone). */
  readonly roomBeside: boolean;
  readonly own: string | null | undefined;
  readonly daemon: string | undefined;
  readonly ferret: string | undefined;
}): BesideWay =>
  input.daemon === undefined || input.ferret === undefined
    ? 'ask-only'
    : input.inSheet
      ? sheetBesideOwnChat(input)
        ? 'ask-only'
        : 'go-then-ask'
      : input.workspaceHere
        ? 'ask-only'
        : 'go-then-ask';

/** A one-sentence line for whoever pressed, in a live region, gone after a few seconds. */
const say = (text: string): void => {
  const doc = globalThis.document;
  if (doc?.body === undefined) return;
  const line = doc.createElement('div');
  line.setAttribute('role', 'status');
  line.setAttribute('data-open-beside-late', '');
  line.textContent = text;
  line.style.cssText =
    'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147483000;padding:8px 12px;border-radius:8px;background:var(--fy-surface-raised,#222);color:var(--fy-fg,#fff);font-size:14px;max-width:90vw;';
  doc.body.append(line);
  globalThis.setTimeout(() => line.remove(), 6_000);
};

/**
 * Runs `ask` once the workspace of `ferret` listens, looking every {@link ASK_POLL_MS}; drops it when the address no longer is `at` (another
 * page was opened) and, after {@link ASK_WAIT_MS}, says {@link ASK_LATE}. Returns how to cancel.
 */
export function askWhenListening(
  at: { readonly daemon: string; readonly ferret: string; readonly path: string },
  ask: () => void,
  clock: {
    readonly now: () => number;
    readonly every: (fn: () => void, ms: number) => () => void;
    readonly path: () => string;
  } = {
    now: () => Date.now(),
    every: (fn, ms) => {
      const timer = globalThis.setInterval(fn, ms);
      return () => globalThis.clearInterval(timer);
    },
    path: () => globalThis.location?.pathname ?? '',
  },
  late: (text: string) => void = say,
): () => void {
  const began = clock.now();
  const stop = clock.every(() => {
    if (clock.path() !== at.path) return stop();
    if (hasSidePanelListener(at.daemon, at.ferret)) {
      stop();
      ask();
    } else if (clock.now() - began >= ASK_WAIT_MS) {
      stop();
      late(ASK_LATE);
    }
    return undefined;
  }, ASK_POLL_MS);
  return stop;
}

/** For a reader: `beside(ask)` runs `ask` (which shows the tab) in the way that gets the tab SEEN. */
export function useOpenBeside(daemon: string | undefined, ferret: string | undefined): (ask: () => void) => void {
  const close = useCloseOverlay();
  const own = useOverlayOwnChat();
  const workspace = useFerretWorkspace();
  const insideWorkspace = workspace !== null && workspace.ferret === ferret && workspace.daemon === daemon;
  const roomBeside = useLayoutMode() !== 'drawer';
  const navigate = useOptionalRouter()?.navigate;
  return useCallback(
    ask => {
      // Decided AT THE PRESS, not from a context: the chat builds its readers above the workspace it draws, so a context read there is always empty.
      // A panel drawn inside this ferret's workspace is in it; the chat is not (it is built above its workspace), so a workspace that listens now counts too.
      const workspaceHere =
        insideWorkspace || (daemon !== undefined && ferret !== undefined && hasSidePanelListener(daemon, ferret));
      const way = besideWay({ inSheet: close !== undefined, workspaceHere, roomBeside, own, daemon, ferret });
      if (way === 'go-then-ask' && daemon !== undefined && ferret !== undefined && navigate !== undefined) {
        const path = chatAddress(daemon, ferret);
        navigate(path);
        askWhenListening({ daemon, ferret, path }, ask);
      } else ask();
    },
    [close, own, insideWorkspace, roomBeside, daemon, ferret, navigate],
  );
}

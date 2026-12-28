/**
 * ASKING THE SIDE COLUMN FOR A TAB FROM OUTSIDE IT. The ferret page's header (its Options menu) is drawn beside the workspace,
 * not inside it, so it cannot reach the workspace's own `showPanel` (`ferret-workspace-actions.tsx`). It asks here instead:
 * the workspace of the ferret it names listens and shows that tab, opening a shut column (a phone moves its chip).
 *
 * A request is an event, never state: one made while no workspace for that ferret is listening is dropped, so a page that
 * opens later does not jump to a tab somebody asked for a minute ago.
 */
import { useEffect } from 'react';

export interface SidePanelRequest {
  /** The daemon the ferret is on; absent: any (a client that cannot say which it is). */
  readonly daemon?: string | undefined;
  readonly ferret: string;
  /** The panel id (`ferret-info`), not its key. */
  readonly panelId: string;
}

const listeners = new Set<(request: SidePanelRequest) => void>();

/** The ferrets whose workspace listens now (`daemon\u0000ferret`, one count each: a phone and a wide page may both be drawn). */
const listening = new Map<string, number>();
const listenKey = (daemon: string, ferret: string): string => `${daemon}\u0000${ferret}`;

/** Whether a workspace of this ferret on this machine listens for requests now: an ask made before it does would be dropped. */
export const hasSidePanelListener = (daemon: string, ferret: string): boolean =>
  (listening.get(listenKey(daemon, ferret)) ?? 0) > 0;

/** Asks the workspace of `request.ferret` to show a side tab. */
export const requestSidePanel = (request: SidePanelRequest): void => {
  for (const listener of [...listeners]) listener(request);
};

/** Starts listening for the side tabs asked of this ferret's workspace; returns how to stop. The hook below is this for one mounted workspace. */
export function listenForSidePanels(daemon: string, ferret: string, show: (panelId: string) => void): () => void {
  const listener = (request: SidePanelRequest): void => {
    if (request.ferret === ferret && (request.daemon === undefined || request.daemon === daemon)) show(request.panelId);
  };
  listeners.add(listener);
  const key = listenKey(daemon, ferret);
  listening.set(key, (listening.get(key) ?? 0) + 1);
  return () => {
    listeners.delete(listener);
    listening.set(key, Math.max(0, (listening.get(key) ?? 1) - 1));
  };
}

/** Shows the tabs this ferret's workspace is asked for. `show` is the workspace's own way of bringing a panel on screen. */
export function useSidePanelRequests(daemon: string, ferret: string, show: (panelId: string) => void): void {
  useEffect(() => listenForSidePanels(daemon, ferret, show), [daemon, ferret, show]);
}

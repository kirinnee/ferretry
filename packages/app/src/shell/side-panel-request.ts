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

/** Asks the workspace of `request.ferret` to show a side tab. */
export const requestSidePanel = (request: SidePanelRequest): void => {
  for (const listener of [...listeners]) listener(request);
};

/** Shows the tabs this ferret's workspace is asked for. `show` is the workspace's own way of bringing a panel on screen. */
export function useSidePanelRequests(daemon: string, ferret: string, show: (panelId: string) => void): void {
  useEffect(() => {
    const listener = (request: SidePanelRequest): void => {
      if (request.ferret === ferret && (request.daemon === undefined || request.daemon === daemon))
        show(request.panelId);
    };
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, [daemon, ferret, show]);
}

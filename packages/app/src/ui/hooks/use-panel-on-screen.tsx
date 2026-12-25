/**
 * Is the PANEL this component is drawn in on show? A panel of the ferret's side column stays mounted behind the others once it has
 * been shown (a terminal keeps its stream), so "mounted" is not "seen": a poll that belongs to a panel nobody is looking at is a
 * request nobody reads. `PanelSlot` is the one place that knows which panel is on show and says so here; a component outside a slot
 * (a page, a dialog, a test harness) is simply always on show.
 *
 * Read it where a panel starts a timer, a poll or a stream: stop while it is `false`, read once when it turns `true` again. It says
 * nothing about the browser tab being hidden (that is `useDocumentVisible`): a panel is on show when both are true.
 */

import { type ReactNode, createContext, useContext } from 'react';

const PanelOnScreen = createContext(true);

/** Says whether the panel drawn inside `children` is on show. Only `PanelSlot` mounts it. */
export function PanelOnScreenProvider({
  onScreen,
  children,
}: {
  readonly onScreen: boolean;
  readonly children: ReactNode;
}) {
  return <PanelOnScreen.Provider value={onScreen}>{children}</PanelOnScreen.Provider>;
}

/** Whether the panel this component is drawn in is on show; `true` outside a panel slot. */
export const usePanelOnScreen = (): boolean => useContext(PanelOnScreen);

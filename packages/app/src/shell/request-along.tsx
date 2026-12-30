/**
 * WHAT STANDS IN THE MESSAGE BOX GOES WITH THE PRESS ON A REQUEST (the owner, 2026-12-29: "pressing any options should include the composer text"). A Request has no note
 * to carry words, so they follow the answer as his message to the ferret, once the machine has the answer. A host that has a message box (an item's page, a ferret's chat) hands
 * it to the cards under it through this seam; with no host box a card answers as it always did.
 */
import { createContext, type ReactNode, useContext } from 'react';

/**
 * Called when an answer is pressed (`choice`: the one pressed). Gives the act that sends what stands in the box, for the moment the machine took the answer; a refused answer
 * never calls it, so everything stays in the box. `undefined`: nothing in the box can go.
 */
export type RequestAlong = (choice: string) => (() => void) | undefined;

const AlongContext = createContext<RequestAlong | null>(null);

export function RequestAlongProvider({
  along,
  children,
}: {
  readonly along: RequestAlong | null;
  readonly children: ReactNode;
}) {
  return <AlongContext.Provider value={along}>{children}</AlongContext.Provider>;
}

/** The host's message box for the card being drawn; none where the host has no box. */
export const useRequestAlong = (): RequestAlong | null => useContext(AlongContext);

/**
 * THE RULE: a press that answers an item takes along what stands in the message box. A Request has no note to carry the words, so they follow the answer as
 * his message to the ferret. They are read at the press and sent when the card says the machine took that press (`onTaken`), once; an answer that was refused, a Request that
 * another device decided and one that ran out send nothing and leave the words in the box. A host that has a message box (an item's page, a ferret's chat) hands it to the cards
 * under it through this seam; where there is none (the window, a list) a card answers as it always did.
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

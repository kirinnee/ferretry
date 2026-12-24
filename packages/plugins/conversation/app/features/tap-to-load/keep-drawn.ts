/**
 * WHAT IS DRAWN STAYS DRAWN when the link turns slow. A "Tap to load" button saves the bytes nobody asked for yet; taking away
 * a picture whose bytes are here (or on their way) saves nothing, and takes the viewer open over it, a page's state or a
 * terminal's text away from the person who is reading it.
 *
 * Only the content knows when that is, so the content says it: {@link useKeepDrawn} holds the {@link TapToLoad} above it for
 * as long as `drawn` is true. Pictures far up the chat are mounted but have asked for nothing: they hold nothing and turn
 * into a button. A picture that failed holds nothing either, so on a slow link its button is the way to ask again.
 */

import { createContext, useContext, useEffect } from 'react';

/** Holds the content on screen; the returned function lets it go. */
export type KeepDrawn = () => () => void;

/** The hold of the `TapToLoad` above; outside one there is nothing to hold. */
export const KeepDrawnContext = createContext<KeepDrawn>(() => () => undefined);

/** Heavy content calls this with whether it is drawn, or has asked for its bytes. */
export const useKeepDrawn = (drawn: boolean): void => {
  const keep = useContext(KeepDrawnContext);
  useEffect(() => (drawn ? keep() : undefined), [drawn, keep]);
};

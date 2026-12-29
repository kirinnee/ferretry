/**
 * TOO NEW TO TOUCH: after a press the next item stands under the same thumb in the same frame, so for half a second it takes no touch.
 * The second tap of a double tap is not an answer to the item that came (the deck does the same for its cards), nor is a tap that was meant for the chat
 * an answer to the item that opened over it by itself.
 */

import { useCallback, useEffect, useState } from 'react';

const FRESH_MS = 500;

/** Whether it is too new now, and how to begin again. `begins`: it is new from the start. */
export const useFresh = (begins: () => boolean): readonly [boolean, () => void] => {
  // Counted, so a second press during the half second starts it anew; 0 is "not fresh".
  const [turn, setTurn] = useState(() => (begins() ? 1 : 0));
  useEffect(() => {
    if (turn === 0) return undefined;
    const timer = setTimeout(() => setTurn(0), FRESH_MS);
    return () => clearTimeout(timer);
  }, [turn]);
  return [turn > 0, useCallback(() => setTurn(last => last + 1), [])];
};

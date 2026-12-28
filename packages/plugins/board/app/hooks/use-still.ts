/**
 * WHETHER WHAT IS ON THE SCREEN HAS STOOD STILL FOR A MOMENT. A button that comes to stand where another one was just pressed must not take the second
 * tap of that press: it waits until nothing moved for `forMs`. What is there at the first look is still already.
 */
import { useEffect, useState } from 'react';

export const useStill = (
  /** Another value: something moved. */
  what: string,
  forMs: number,
): boolean => {
  // Counted, not compared: back where it was a moment ago is a move too.
  const [now, setNow] = useState({ what, move: 0 });
  if (now.what !== what) setNow({ what, move: now.move + 1 });
  const { move } = now;
  const [stood, setStood] = useState(0);
  useEffect(() => {
    if (move === stood) return undefined;
    const timer = setTimeout(() => setStood(move), forMs);
    return () => clearTimeout(timer);
  }, [move, stood, forMs]);
  return now.what === what && move === stood;
};

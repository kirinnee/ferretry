/** Whether the words in a message box were begun under what stands over it NOW: words begun before that were written for something else, and answer nothing. */
import { useEffect, useRef } from 'react';

/** `asked`: what is asked now, `undefined` while it is not known. The answer takes when the words were begun, as the box says it (`ComposerQuoteTarget.begunAt`). */
export const useBegunUnder = (asked: string | undefined): ((begun: number | undefined) => boolean) => {
  const since = useRef<number | undefined>(undefined);
  useEffect(() => {
    since.current = asked === undefined ? undefined : performance.now();
  }, [asked]);
  return begun => since.current !== undefined && begun !== undefined && begun > since.current;
};

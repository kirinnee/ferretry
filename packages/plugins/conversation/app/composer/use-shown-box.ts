import { type RefObject, useEffect } from 'react';
import { type DaemonFerretScope } from './seam.ts';
import { showBox } from './instant-send.ts';

/**
 * This composer's box is the one on screen for `scope`: a refusal's words (see `giveWordsBack`) go into it, whichever
 * composer sent them and whether that one has gone. `current` is the box's text, read at the moment the words arrive.
 */
export const useShownBox = (
  scope: DaemonFerretScope,
  current: RefObject<string>,
  setDraft: (text: string) => void,
): void => {
  useEffect(
    () =>
      showBox(scope, {
        read: () => current.current,
        write: text => {
          current.current = text;
          setDraft(text);
        },
      }),
    [scope, current, setDraft],
  );
};

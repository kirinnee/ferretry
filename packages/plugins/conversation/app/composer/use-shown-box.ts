import { type RefObject, useEffect } from 'react';
import { flushSync } from 'react-dom';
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
          // DRAWN AT ONCE: the words come from a promise (a refused send), never from a render, so the box can be drawn in the same breath. Then a key,
          // Send, Vim and the format keys all meet the new draft; a write that cannot be drawn at once (inside an effect) is the composer's net.
          flushSync(() => setDraft(text));
        },
      }),
    [scope, current, setDraft],
  );
};

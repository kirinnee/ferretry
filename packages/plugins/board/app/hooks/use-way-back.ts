/**
 * THE WAY OUT OF A CARD THAT HAS ITS OWN ADDRESS (`/board/F1`, `/task/F1`): one real step back in the shell's trail, the same step
 * the phone's Back makes, so the reader stands again where the card was opened (a project's Board tab, a topic, the Inbox, a chat, the
 * card it was a child of) with that page as it was left. Nothing is remembered here: the router's trail is the one memory. A card with
 * nothing behind it (a link opened cold) goes to the Board.
 */
import { useOptionalRouter } from '@ferretry/app';
import { useCallback, useEffect, useRef } from 'react';
import { navigateTo } from '../lib/navigate.ts';
import { boardPath } from '../lib/paths.ts';

export const useWayBack = (): (() => void) => {
  const router = useOptionalRouter();
  // A step back lands a moment after the press: a second press before it does (a double tap, Escape held down) is the same press.
  const leaving = useRef(false);
  const entry = router?.entryKey;
  // biome-ignore lint/correctness/useExhaustiveDependencies: another entry on screen is what ends the step
  useEffect(() => {
    leaving.current = false;
  }, [entry]);
  return useCallback((): void => {
    if (router === null) {
      navigateTo(boardPath());
      return;
    }
    if (leaving.current) return;
    leaving.current = true;
    if (router.previousPath === undefined) router.navigate(boardPath());
    else router.go(-1);
  }, [router]);
};

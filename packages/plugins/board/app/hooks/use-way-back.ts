/**
 * THE WAY OUT OF A CARD THAT HAS ITS OWN ADDRESS (`/board/F1`, `/task/F1`): one real step back in the shell's trail, the same step
 * the phone's Back makes, so the reader stands again where the card was opened (a project's Board tab, a topic, the Inbox, a chat, the
 * card it was a child of) with that page as it was left. Nothing is remembered here: the router's trail is the one memory. A card with
 * nothing behind it (a link opened cold) goes to the Board.
 */
import { useOptionalRouter } from '@ferretry/app';
import { useCallback } from 'react';
import { navigateTo } from '../lib/navigate.ts';
import { boardPath } from '../lib/paths.ts';

export const useWayBack = (): (() => void) => {
  const router = useOptionalRouter();
  return useCallback((): void => {
    if (router === null) navigateTo(boardPath());
    else if (router.previousPath === undefined) router.navigate(boardPath());
    else router.go(-1);
  }, [router]);
};

/**
 * OPEN IN CHAT, the one way from an item to the talk about it: its ferret's chat is to be seen, and the item is the subject of the message box there
 * (`lib/chat-subject.ts`). Opened over that very chat, the item closes; from anywhere else the chat takes the item's place, so Back never leads to an item he has
 * just written on: it leads to the page the item was opened from, and to the Inbox where nothing was open before it.
 */
import { useCallback } from 'react';
import type { AskRow } from '../../contract/index.ts';
import { takeFullEntryOut } from '../features/agenda/item/full-entry.ts';
import { useAgendaLinks } from '../lib/agenda-links.ts';
import { chatSubject } from '../lib/chat-subject.ts';
import { closedItems } from '../lib/closed-items.ts';
import { markSpoken } from '../lib/first-item.ts';
import { useCloseOverlay, useOverlayOwnChat, useRouter } from '../shell.ts';

export function useOpenInChat(daemon: string): (row: AskRow, ferret: string) => void {
  const { navigate, previousPath } = useRouter();
  const links = useAgendaLinks();
  const close = useCloseOverlay();
  const over = useOverlayOwnChat();
  return useCallback(
    (row, ferret) => {
      const place = `${daemon}/${ferret}`;
      // He asked for the chat: the item does not open over it by itself.
      markSpoken(place);
      closedItems.note(daemon, row, undefined);
      chatSubject.take({ daemon, ferret, row });
      takeFullEntryOut(() => {
        if (close !== undefined && over === place) close();
        else {
          const behind = previousPath !== undefined;
          if (!behind) navigate(links.agenda(daemon), { replace: true });
          navigate(links.chat(daemon, ferret), { replace: behind });
        }
      });
    },
    [daemon, navigate, previousPath, links, close, over],
  );
}

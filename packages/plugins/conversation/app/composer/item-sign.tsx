/**
 * THE BOX OF AN AGENDA ITEM SAYS WHERE ITS WORDS GO. It stands on the very place of the chat's box and is the same composer, so it wears a
 * sign: the tray, and the small word "Item" once there are words. And because the chat's own box is hidden meanwhile, "Draft" (a pencil on
 * a phone) says that something unsent waits there: words, a file or a place. A press on it closes the item. Where the chat and its item share one
 * box (`chat/item-box.ts`) the line over the box says all of that, and this sign is not drawn.
 */
import { useCloseOverlay, useOverlayOwnChat } from '@ferretry/app';
import { Inbox, Pencil } from 'lucide-react';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { itemBoxKey, useItemBox } from '../chat/item-box.ts';
import { daemonConnection, daemonFerretKey, daemonFerretScope } from './seam.ts';

/** The sign in front of the first line; the field's first line is indented by its width (chat.css), so the second has the whole width. */
export function ItemSign({ words }: { readonly words: boolean }) {
  const mark = useRef<HTMLSpanElement | null>(null);
  // An emptied field stands at its first line again, whether or not the browser tells of a scroll.
  useEffect(() => {
    if (!words) mark.current?.parentElement?.removeAttribute('data-scrolled');
  }, [words]);
  return (
    <span aria-hidden="true" className="fy-composer-sign" data-item-sign="" ref={mark}>
      <Inbox size={16} />
      {words ? <span>Item</span> : null}
    </span>
  );
}

/** The field scrolled away from its first line, where the sign stands. */
export const scrolledDown = (field: EventTarget): boolean => field instanceof Element && field.scrollTop > 0;

const waiting = new Set<string>();
const listeners = new Set<() => void>();
const tell = (): void => {
  for (const listener of [...listeners]) listener();
};
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Every box says whether something unsent waits in it. */
export function useSayWaiting(key: string, waits: boolean): void {
  useEffect(() => {
    if (!waits) return undefined;
    waiting.add(key);
    tell();
    return () => {
      waiting.delete(key);
      tell();
    };
  }, [key, waits]);
}

/** Whether something unsent waits in the box of this key. */
export const useWordsWait = (key: string): boolean =>
  useSyncExternalStore(
    subscribe,
    () => waiting.has(key),
    () => false,
  );

/** Whether the item of this box lies over its own ferret's chat (never in Answer quickly, never on an item's page alone). */
export const useOverItsChat = (daemonId: string, ferretId: string): boolean =>
  useOverlayOwnChat() === `${daemonId}/${ferretId}`;

export function WaitsInChat({ daemonId, ferretId }: { readonly daemonId: string; readonly ferretId: string }) {
  const over = useOverItsChat(daemonId, ferretId);
  const close = useCloseOverlay();
  const key = daemonFerretKey(daemonFerretScope(daemonConnection(daemonId), ferretId));
  const waits = useWordsWait(key);
  const oneBox = useItemBox(itemBoxKey(daemonId, ferretId)).item !== undefined;
  if (!over || !waits || oneBox || close === undefined) return null;
  return (
    <button
      aria-label="Unsent words wait in the chat"
      className="fy-composer-waits"
      data-chat-waits=""
      onClick={close}
      title="Unsent words wait in the chat"
      type="button"
    >
      <Pencil aria-hidden="true" size={14} />
      <span>Draft</span>
    </button>
  );
}

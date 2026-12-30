/**
 * ONE MESSAGE BOX for a ferret's page. An item that stands over its own ferret's chat brings no second box: the chat lends the place of its own,
 * at its own foot, and the item's sheet ends above it. ONE BOX, ONE ARROW (the owner, 2026-12-29: "it always writes to chat. but if we have an agenda, it is
 * automatically a reply to agenda"): while an item stands there the words are a reply to it; closing it is the way to write about something else.
 *
 * Each of the two keeps its own words, files, dictation and send, and the one out of sight lives on, out of reach. So what waits in the chat's box when an
 * item opens is never taken along by it, whatever happens to the item meanwhile.
 *
 * What stands where is a fact of the page on the screen: kept in memory, by computer and ferret.
 */
import { useCallback, useSyncExternalStore } from 'react';

export interface ItemBox {
  /** Where the item's box is drawn, at the foot of its ferret's chat. */
  readonly place?: HTMLElement | undefined;
  /** The item that stands over the chat, by its number; none while the chat is alone. */
  readonly item?: string | undefined;
}

const NONE: ItemBox = {};
const boxes = new Map<string, ItemBox>();
const listeners = new Set<() => void>();

export const itemBoxKey = (daemon: string, ferret: string): string => `${daemon}/${ferret}`;

const boxOf = (key: string): ItemBox => boxes.get(key) ?? NONE;

const set = (key: string, next: ItemBox): void => {
  if (next.place === undefined && next.item === undefined) boxes.delete(key);
  else boxes.set(key, next);
  for (const listener of [...listeners]) listener();
};

/** The chat offers the place; answers how to take it back. */
export const offerItemPlace = (key: string, place: HTMLElement): (() => void) => {
  set(key, { ...boxOf(key), place });
  return () => {
    if (boxOf(key).place !== place) return;
    // While the place still stands on the page: what is drawn in it leaves before it goes, with its caret.
    guests.get(key)?.();
    set(key, { ...boxOf(key), place: undefined });
  };
};

const guests = new Map<string, () => void>();
/** What is drawn in the lent place, told right before that place goes. */
export const beforePlaceGoes = (key: string, leave: () => void): (() => void) => {
  guests.set(key, leave);
  return () => {
    if (guests.get(key) === leave) guests.delete(key);
  };
};

/** An item stands over the chat: the words are a reply to it. */
export const takeItemBox = (key: string, id: string): (() => void) => {
  set(key, { ...boxOf(key), item: id });
  return () => {
    if (boxOf(key).item === id) set(key, { ...boxOf(key), item: undefined });
  };
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export function useItemBox(key: string): ItemBox {
  const read = useCallback(() => boxOf(key), [key]);
  return useSyncExternalStore(subscribe, read, read);
}

/**
 * ONE MESSAGE BOX for a ferret's page. An item that stands over its own ferret's chat brings no second box: the chat lends the place of its own,
 * at its own foot, and the item's sheet ends above it. A press on the line over the box ("To: …", box-to.tsx) says whom the words go to, the item or the chat.
 *
 * Each of the two keeps its own words, files, dictation and send, and the one out of sight lives on, out of reach. So nothing typed for the item can go
 * to the chat, or the other way round, whatever happens to the item meanwhile.
 *
 * What stands where is a fact of the page on the screen: kept in memory, by computer and ferret.
 */
import { useCallback, useSyncExternalStore } from 'react';

export type BoxTo = 'item' | 'chat';

export interface ItemBox {
  /** Where the item's box is drawn, at the foot of its ferret's chat. */
  readonly place?: HTMLElement | undefined;
  /** The item that stands over the chat, by its number and its title; none while the chat is alone. */
  readonly item?: { readonly id: string; readonly topic: string } | undefined;
  readonly to: BoxTo;
}

const NONE: ItemBox = { to: 'item' };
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

/** An item stands over the chat: the words go to it until the person says otherwise. */
export const takeItemBox = (key: string, id: string): (() => void) => {
  set(key, { ...boxOf(key), item: { id, topic: `^${id}` }, to: 'item' });
  return () => {
    if (boxOf(key).item?.id === id) set(key, { ...boxOf(key), item: undefined, to: 'item' });
  };
};

/** The title the item wears now. A new one changes nothing of whom the words go to. */
export const nameItemBox = (key: string, id: string, topic: string): void => {
  const held = boxOf(key);
  if (held.item?.id === id && held.item.topic !== topic) set(key, { ...held, item: { id, topic } });
};

export const setBoxTo = (key: string, to: BoxTo): void => {
  if (boxOf(key).item !== undefined && boxOf(key).to !== to) set(key, { ...boxOf(key), to });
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

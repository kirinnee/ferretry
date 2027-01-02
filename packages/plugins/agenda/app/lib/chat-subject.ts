/**
 * THE ITEM A CHAT IS ABOUT RIGHT NOW: "Open in chat" on an item leads to its ferret's chat with this item as the subject of the message box, by its name and with
 * an X. It is this page's alone and for one item at a time; nothing of it is sent or stored, and a send that carries it takes it off.
 */
import type { AskRow } from '../../contract/index.ts';

export interface ChatSubject {
  readonly daemon: string;
  readonly ferret: string;
  readonly row: AskRow;
}

let now: ChatSubject | undefined;
const listeners = new Set<() => void>();
const set = (next: ChatSubject | undefined): void => {
  if (next === now) return;
  now = next;
  for (const listener of [...listeners]) listener();
};

export const chatSubject = {
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  now: (): ChatSubject | undefined => now,
  take: (subject: ChatSubject): void => set(subject),
  /** Without `row`: whatever it is. */
  drop: (id?: string): void => {
    if (id === undefined || now?.row.id === id) set(undefined);
  },
};

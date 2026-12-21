import { useEffect, useSyncExternalStore } from 'react';

/**
 * WHETHER THE FERRET PAGE'S SIDE COLUMN IS EXPANDED over the whole row (wide screens; every side tab has the button). The
 * column takes the row and the chat stays mounted but hidden, so its draft, its scroll and its stream survive; "Back to chat"
 * (the same button), Esc, or choosing "Open chat"/"Reply" for this ferret goes back. It is the visit's own choice and never
 * remembered: a fresh load, and a different ferret's page, start with the chat. Shaped for `useSyncExternalStore`.
 */
class SideExpand {
  readonly #listeners = new Set<() => void>();
  #expanded = false;

  readonly get = (): boolean => this.#expanded;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  set(expanded: boolean): void {
    if (expanded === this.#expanded) return;
    this.#expanded = expanded;
    for (const listener of this.#listeners) listener();
  }
}

/** The one the shell's ferret pages share. */
export const sideExpand = new SideExpand();

/** Whether a key press belongs to the page behind it: a field, a terminal, a menu or a dialog uses Esc for itself. */
const usesEscape = (target: EventTarget | null): boolean => {
  const element = target as HTMLElement | null;
  if (typeof element?.closest !== 'function') return false;
  return element.closest('input, textarea, select, [contenteditable], [role="dialog"], [role="menu"], .xterm') !== null;
};

/**
 * The expanded state of the page this is called from, and the Esc that leaves it. The column goes back to the chat when the page
 * goes away (a different ferret, another screen): the state is the visit's, never a ferret's. While it is not `available` (the
 * column is shut, or Chat is the selected tab) the choice is dropped, so the next side tab opens beside the chat.
 */
export function useSideExpand(available: boolean): boolean {
  const expanded = useSyncExternalStore(sideExpand.subscribe, sideExpand.get, sideExpand.get);
  const on = available && expanded;
  useEffect(() => {
    if (!on) return undefined;
    const leave = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || usesEscape(event.target)) return;
      sideExpand.set(false);
    };
    document.addEventListener('keydown', leave);
    return () => document.removeEventListener('keydown', leave);
  }, [on]);
  useEffect(() => {
    if (!available) sideExpand.set(false);
  }, [available]);
  useEffect(() => () => sideExpand.set(false), []);
  return on;
}

/**
 * OPENING THE AGENDA: one function, the same from the menu, a chip, a badge, a link to an item in a chat or a tap on a notification.
 *
 * The Agenda is an OVERLAY over whatever the person is looking at (a panel at 1280, a sheet at 390), never a change of page: the chat behind
 * stays mounted with its scroll place, its draft and its voice. A plugin may not import Agenda's app half, so the dispatch lives here, on the
 * shell's public API like `openRequest`; the Agenda's own background view (one per paired machine) reads it and draws the overlay.
 *
 * `openAgenda({ daemon })` opens the list; `{ daemon, ask }` opens that item inside it (Back leads to the list first);
 * `{ daemon, ferret }` opens the list narrowed to one ferret. It holds names and ids only, can come before the overlay has mounted, and
 * a second call replaces the first (one overlay per machine).
 */
import { useSyncExternalStore } from 'react';

/** What the overlay shows: the list, one item of it, or one ferret's part of it. With both, the item opens and the ferret is the list Back leads to. */
export interface AgendaTarget {
  readonly daemon: string;
  /** An item (`A3`) to open inside the overlay; Back leads to the list first. */
  readonly ask?: string;
  /** A ferret id: the list narrowed to what that ferret raised (and, with `ask`, the list Back leads to first). */
  readonly ferret?: string;
}

const open = new Map<string, AgendaTarget>();
const listeners = new Set<() => void>();

const tell = (): void => {
  for (const listener of [...listeners]) listener();
};

/** Opens (or moves) the Agenda overlay on one machine. */
export function openAgenda(target: AgendaTarget): void {
  open.set(
    target.daemon,
    target.ask === undefined
      ? { daemon: target.daemon, ...(target.ferret === undefined ? {} : { ferret: target.ferret }) }
      : { daemon: target.daemon, ask: target.ask, ...(target.ferret === undefined ? {} : { ferret: target.ferret }) },
  );
  tell();
}

/** Closes it: what was behind is exactly where it was. */
export function closeAgenda(daemon: string): void {
  if (open.delete(daemon)) tell();
}

/** For the Agenda's own overlay: what is open on a machine now (`undefined`: nothing), and a way to hear a change. */
export const agendaOverlay = {
  current: (daemon: string): AgendaTarget | undefined => open.get(daemon),
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

/** What is open on `daemon`, re-read when it changes. */
export function useAgendaTarget(daemon: string): AgendaTarget | undefined {
  return useSyncExternalStore(
    agendaOverlay.subscribe,
    () => open.get(daemon),
    () => undefined,
  );
}

/**
 * The same for a component: `open(target)` and `close(daemon?)` (no machine: every overlay), stable between draws, so a chip, a row or a
 * badge takes them as they are. A chat's chip calls `open({ daemon, ferret })`; a link to an item `open({ daemon, ferret, ask })`.
 */
export function useAgendaOverlay(): {
  readonly open: (target: AgendaTarget) => void;
  readonly close: (daemon?: string) => void;
} {
  return HANDLES;
}

const HANDLES = {
  open: openAgenda,
  close: (daemon?: string): void => {
    if (daemon !== undefined) closeAgenda(daemon);
    else for (const each of [...open.keys()]) closeAgenda(each);
  },
} as const;

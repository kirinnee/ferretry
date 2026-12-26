/**
 * OPENING THE AGENDA OVER WHAT IS THERE. The Agenda's screens are overlay screens (`layer: 'overlay'`, manifest/actions/10-roll-up),
 * so the ADDRESS is the only truth: opening is going to the address, and the page the person was on stays mounted under it.
 * `open({ daemon })` is the whole Agenda; `open({ daemon, ferret, ask })` is that item, with the list one Back step behind it
 * (item, then list, then the page: each Back is exactly one step). From an item already open, another item REPLACES it, so going from
 * item to item never piles up steps for Back. `close()` takes the overlay's own steps out again.
 */
import { useCallback } from 'react';
import { useCloseOverlay, useRouter } from '../shell.ts';
import { useAgendaLinks } from './agenda-links.ts';

export interface AgendaOpenTarget {
  readonly daemon: string;
  /** With `ask`: the ferret whose item it is. */
  readonly ferret?: string;
  readonly ask?: string;
  /** With `ask`: the item and nothing behind it but the page (Back from it leads to the chat, not to the list). */
  readonly alone?: true;
}

export function useAgendaOverlay(): {
  readonly open: (target: AgendaOpenTarget) => void;
  readonly close: () => void;
} {
  const router = useRouter();
  const links = useAgendaLinks();
  const closeOverlay = useCloseOverlay();
  const { navigate, route } = router;
  const inside = route.kind === 'screen' && route.screen.layer === 'overlay';
  const onItem = inside && route.screen.id === 'agenda-ask';
  const open = useCallback(
    (target: AgendaOpenTarget): void => {
      if (target.ask !== undefined && target.ferret !== undefined) {
        // From a list already open the item is one step on; from anywhere else the list goes first, so Back leads to it.
        if (!inside && target.alone !== true) navigate(links.agenda(target.daemon));
        navigate(links.ask(target.daemon, target.ferret, target.ask), onItem ? { replace: true } : {});
      } else if (!inside) navigate(links.agenda(target.daemon));
    },
    [inside, onItem, links, navigate],
  );
  const close = useCallback((): void => closeOverlay?.(), [closeOverlay]);
  return { open, close };
}

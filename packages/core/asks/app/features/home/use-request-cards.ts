/**
 * THE CARDS THE REQUESTS MODAL LISTS, READ FOR THE FIRST PAGE: every kind registered on this machine (`useRequestKinds`) is
 * listed once on open and again whenever THAT kind says it changed. At most one read of a kind is out, a change meanwhile
 * marks it dirty and it is read once more, and what a kind last listed stays while the next read is out. No timer: the
 * modal's own 3-second poll is for a card on screen, not for a page.
 */
import { type RequestCard, type RequestKind, useRequestKinds } from '@ferretry/app';
import { useEffect, useState } from 'react';
import { listKind } from '../requests/kind-reads.ts';

export type RequestCardsRead =
  | { readonly status: 'reading' }
  | { readonly status: 'ready'; readonly cards: readonly RequestCard[] }
  /** Every kind that was asked failed its first read. */
  | { readonly status: 'failed' };

interface KindState {
  cards: readonly RequestCard[] | undefined;
  failed: boolean;
  inFlight: boolean;
  dirty: boolean;
}

export function useRequestCards(daemon: string, enabled: boolean): RequestCardsRead {
  const kinds = useRequestKinds(daemon);
  const [read, setRead] = useState<RequestCardsRead>({ status: 'reading' });
  useEffect(() => {
    if (!enabled) {
      setRead({ status: 'reading' });
      return undefined;
    }
    const states = new Map<RequestKind, KindState>();
    let alive = true;
    const publish = (): void => {
      if (!alive) return;
      const all = [...states.values()];
      if (all.length === 0) {
        setRead({ status: 'ready', cards: [] });
        return;
      }
      const answered = all.filter(state => state.cards !== undefined);
      if (answered.length === 0) {
        setRead(all.every(state => state.failed) ? { status: 'failed' } : { status: 'reading' });
        return;
      }
      // A kind that has not answered yet (or failed) shows nothing of its own and holds nobody else back.
      setRead({ status: 'ready', cards: answered.flatMap(state => state.cards ?? []) });
    };
    const readKind = (kind: RequestKind, fresh = true): void => {
      const state = states.get(kind) as KindState;
      if (state.inFlight) {
        state.dirty = true;
        return;
      }
      state.inFlight = true;
      state.dirty = false;
      void listKind(kind, { fresh }).then(
        cards => {
          state.inFlight = false;
          state.cards = cards;
          state.failed = false;
          publish();
          if (state.dirty) readKind(kind, true);
        },
        () => {
          state.inFlight = false;
          state.failed = true;
          publish();
          if (state.dirty) readKind(kind, true);
        },
      );
    };
    for (const kind of kinds) states.set(kind, { cards: undefined, failed: false, inFlight: false, dirty: false });
    const stops = kinds.map(kind => kind.subscribe?.(() => readKind(kind)));
    for (const kind of kinds) readKind(kind, false);
    publish();
    return () => {
      alive = false;
      for (const stop of stops) stop?.();
    };
  }, [kinds, enabled]);
  return read;
}

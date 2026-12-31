/**
 * AN ITEM THAT IS CLOSED WITHOUT AN ANSWER. It is noted on this device the moment it opens (`lib/closed-items.ts`), so whichever way it is closed it stays closed. And when
 * it closes onto its own ferret's chat, the words begun in its box go on in the box that stands there then, as an ordinary message: the page is asked as it goes,
 * for the way back of a browser tells nobody before.
 */
import { useEffect, useLayoutEffect, useRef } from 'react';
import type { AskFull } from '../../contract/index.ts';
import type { AgendaRound } from '../lib/agenda-round.ts';
import { closedItems, questionOf } from '../lib/closed-items.ts';
import { type composerQuoteTarget, daemonFerretScope } from '../shell.ts';

interface ItemCloses {
  readonly daemon: string;
  /** The item as it was read; `undefined`: not yet, or it stands where closing it says nothing (Answer quickly). */
  readonly shown: AskFull | undefined;
  readonly round: AgendaRound | undefined;
  readonly ferret: string | undefined;
  /** The address of its ferret's chat, while the item stands over that chat; else nothing. */
  readonly chat: string | undefined;
  readonly box: () => ReturnType<typeof composerQuoteTarget>;
  /** An answer is on its way, or nobody knows whether it arrived: what stands in the box may be part of it. */
  readonly answering: () => boolean;
}

export function useItemCloses(now: ItemCloses): void {
  const { daemon, shown, round } = now;
  const open = shown?.state === 'open' && (round === undefined || round.state === 'open');
  const asked = open ? questionOf(shown, round) : undefined;
  useEffect(() => {
    if (shown !== undefined && asked !== undefined) closedItems.note(daemon, shown, asked);
  }, [daemon, shown, asked]);
  const latest = useRef(now);
  latest.current = now;
  // A layout effect: the box below is still there as this page goes.
  useLayoutEffect(
    () => () => {
      const { ferret, chat, box, answering } = latest.current;
      if (ferret === undefined || chat === undefined || window.location.pathname !== chat || answering()) return;
      box()?.goOnIn?.(daemonFerretScope({ daemonId: latest.current.daemon }, ferret));
    },
    [],
  );
}

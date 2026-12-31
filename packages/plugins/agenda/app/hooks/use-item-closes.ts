/**
 * AN ITEM THAT IS CLOSED WITHOUT AN ANSWER. It is noted on this device the moment it opens (`lib/closed-items.ts`), so whichever way it is closed it stays closed. And when
 * it closes onto its own ferret's chat, the words begun in its box go on in the box that stands there then, as an ordinary message: the page is asked as it goes,
 * for the way back of a browser tells nobody before.
 */
import { useEffect, useLayoutEffect, useRef } from 'react';
import type { AskFull, AskRow } from '../../contract/index.ts';
import type { AgendaRound } from '../lib/agenda-round.ts';
import { closedItems, questionOf } from '../lib/closed-items.ts';
import { type composerQuoteTarget, daemonFerretScope } from '../shell.ts';

interface ItemCloses {
  readonly daemon: string;
  /** What is known of the item; `undefined`: nothing yet, or it stands where closing it says nothing (Answer quickly). */
  readonly subject: AskRow | undefined;
  /** It is answered here, or the answer is on its way: leaving it now is no closing. */
  readonly given: boolean;
  /** The item as it was read. */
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
  const { daemon, subject, given, shown, round } = now;
  const open = !given && subject?.state === 'open' && (round === undefined || round.state === 'open');
  const asked = open ? questionOf(shown, round) : undefined;
  // Also before it is read: he may close it at once.
  useEffect(() => {
    if (open && subject !== undefined) closedItems.note(daemon, subject, asked);
  }, [daemon, open, subject, asked]);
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

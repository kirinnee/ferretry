import { useState } from 'react';
import { RequestBody } from '../shell/request-card.tsx';
import type { RequestCard } from '../shell/request-kinds.ts';
import { ensureDom, mount } from './dom.ts';
import { installManualClock } from './manual-clock.ts';

/** What stands at the foot of the window while the end of a card was never in sight. */
export interface UnseenFoot {
  /** The way to the request stands there. */
  readonly look: boolean;
  /** The answers a person can give at once: they must be the ones that allow nothing. */
  readonly atOnce: readonly string[];
  /** Any other button: always empty, for each of them could allow something nobody saw. */
  readonly other: readonly string[];
}

/**
 * Draws a kind's card as the Requests window does, with nothing of it ever in sight: ONE ROW FOR EACH KIND keeps the rule that nothing is allowed unseen.
 * The page's watch of its buttons (an interval of 100 ms) and its count of how long it stood still run on a made-up clock that nobody moves: the row
 * waits on no real clock (on a full machine a real 100 ms watch outlives the row and the unit guard refuses it), and time stands still for the card
 * exactly as it did in the few milliseconds the row took before, so nothing here can count as looked at by time alone.
 */
export async function unseenFoot(card: RequestCard): Promise<UnseenFoot> {
  const Window = () => {
    const [foot, setFoot] = useState<HTMLElement | null>(null);
    return (
      <>
        <RequestBody
          buttonsAt={foot}
          card={card}
          live
          onDone={() => undefined}
          onRefresh={() => undefined}
          surface="window"
        />
        <footer data-unseen-foot="" ref={setFoot} />
      </>
    );
  };
  // The DOM first: registering it puts happy-dom's own timers over whatever clock stands before it.
  ensureDom();
  const clock = installManualClock();
  const mounted = await mount(<Window />).catch((caught: unknown) => {
    clock.restore();
    throw caught;
  });
  try {
    const buttons = [...mounted.container.querySelectorAll('[data-unseen-foot] button')];
    const said = (some: readonly Element[]): string[] => some.map(each => each.textContent?.trim() ?? '');
    const isLook = (each: Element): boolean => each.hasAttribute('data-request-look');
    const isFree = (each: Element): boolean => each.hasAttribute('data-request-at-once');
    return {
      look: buttons.some(isLook),
      atOnce: said(buttons.filter(isFree)),
      other: said(buttons.filter(each => !isLook(each) && !isFree(each))),
    };
  } finally {
    // The clock comes back also when the unmount throws, or every later row of the file would stand on a stopped one.
    try {
      await mounted.unmount();
    } finally {
      clock.restore();
    }
  }
}

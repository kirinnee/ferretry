import { useState } from 'react';
import { RequestBody } from '../shell/request-card.tsx';
import type { RequestCard } from '../shell/request-kinds.ts';
import { ensureDom, mount } from './dom.ts';
import { installManualClock } from './manual-clock.ts';

/**
 * Draws a kind's card as the Requests window does, with its row of answers at the foot, and says which buttons stand there at once: ONE ROW FOR EACH KIND
 * keeps that every answer a card has is drawn, with nothing of the card read first (a card that hands its row something it does not draw has no button at all).
 * The page's watch of its buttons and its count of how long it stood still run on a made-up clock that nobody moves.
 */
export async function footButtons(card: RequestCard): Promise<string[]> {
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
    return [...mounted.container.querySelectorAll('[data-unseen-foot] button')].map(
      each => each.textContent?.trim() ?? '',
    );
  } finally {
    // The clock comes back also when the unmount throws, or every later row of the file would stand on a stopped one.
    try {
      await mounted.unmount();
    } finally {
      clock.restore();
    }
  }
}

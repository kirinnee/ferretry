import { useState } from 'react';
import { RequestBody } from '../shell/request-card.tsx';
import type { RequestCard } from '../shell/request-kinds.ts';
import { mount } from './dom.ts';

/** What stands at the foot of the window while the end of a card was never in sight. */
export interface UnseenFoot {
  /** The way to the request stands there. */
  readonly look: boolean;
  /** The answers a person can give at once: they must be the ones that allow nothing. */
  readonly atOnce: readonly string[];
  /** Any other button: always empty, for each of them could allow something nobody saw. */
  readonly other: readonly string[];
}

/** Draws a kind's card as the Requests window does, with nothing of it ever in sight: ONE ROW FOR EACH KIND keeps the rule that nothing is allowed unseen. */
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
  const mounted = await mount(<Window />);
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
    await mounted.unmount();
  }
}

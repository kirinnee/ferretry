/**
 * THE CARDS OVER THE TABS OF AN ITEM (owner, 28 Dec 2026: "those colored cards ... limit it to up to 3 cards"): up to three, each with its name, its colour by
 * that name (`lib/item-cards.ts`) and its whole text; never cut, never one inside another. A person's own words stand under "More" alone. Nothing here answers.
 */
import type { OverviewLine } from '@ferretry/core-asks/contract/v2';
import { useId, useState } from 'react';
import { type ItemCard, withTones } from '../../../lib/item-cards.ts';
import { WorkProse } from '../../../shell.ts';
import { useMergeCardsHere } from '../merge-cards-here.tsx';
import './item-overview.css';

function Card({
  card,
  docKey,
  allows,
}: {
  readonly card: ItemCard;
  readonly docKey: string;
  readonly allows: boolean;
}) {
  const [asked, setOpen] = useState(false);
  const open = allows || asked;
  const more = useId();
  const cards = useMergeCardsHere();
  return (
    <section aria-label={card.label} className="fy-item-card" data-item-card={card.label} data-tone={card.tone}>
      <h2 className="fy-item-card__name">{card.label}</h2>
      <WorkProse docKey={docKey} text={card.text} {...cards} />
      {card.more === undefined ? null : (
        <>
          {allows ? null : (
            <button
              aria-controls={more}
              aria-expanded={open}
              className="fy-ask-part__more"
              data-item-card-more=""
              onClick={() => setOpen(!open)}
              type="button"
            >
              {open ? 'Less' : 'More'}
            </button>
          )}
          {open ? (
            <blockquote className="fy-item-card__more" id={more}>
              <WorkProse by="person" docKey={`${docKey}:more`} text={card.more} />
            </blockquote>
          ) : null}
        </>
      )}
    </section>
  );
}

export function ItemOverview({
  id,
  cards,
  allows = false,
}: {
  readonly id: string;
  readonly cards: readonly OverviewLine[];
  /** A press under them allows something: then nothing waits behind "More". */
  readonly allows?: boolean;
}) {
  if (cards.length === 0) return null;
  return (
    <div className="fy-item-cards" data-item-overview="">
      {withTones(cards).map(card => (
        <Card allows={allows} card={card} docKey={`agenda:${id}:overview:${card.label}`} key={card.label} />
      ))}
    </div>
  );
}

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

function Card({ card, docKey }: { readonly card: ItemCard; readonly docKey: string }) {
  const [open, setOpen] = useState(false);
  const more = useId();
  const cards = useMergeCardsHere();
  return (
    <section aria-label={card.label} className="fy-item-card" data-item-card={card.label} data-tone={card.tone}>
      <h2 className="fy-item-card__name">{card.label}</h2>
      <WorkProse docKey={docKey} text={card.text} {...cards} />
      {card.more === undefined ? null : (
        <>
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
          {open ? (
            <blockquote className="fy-item-card__more" id={more}>
              <WorkProse docKey={`${docKey}:more`} text={card.more} />
            </blockquote>
          ) : null}
        </>
      )}
    </section>
  );
}

export function ItemOverview({ id, cards }: { readonly id: string; readonly cards: readonly OverviewLine[] }) {
  if (cards.length === 0) return null;
  return (
    <div className="fy-item-cards" data-item-overview="">
      {withTones(cards).map(card => (
        <Card card={card} docKey={`agenda:${id}:overview:${card.label}`} key={card.label} />
      ))}
    </div>
  );
}

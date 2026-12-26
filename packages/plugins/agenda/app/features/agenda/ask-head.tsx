/**
 * THE HEAD OF AN OPEN ASK, ONE LINE (the owner, 2026-12-25: "super compact"): its topic, cut at the end of the line and shown whole on a
 * press, where it stands in Sort quickly, its tools and an X. What else is to be said of the item stands in its text, which scrolls.
 */

import { X } from 'lucide-react';
import { type ReactNode, useContext, useState } from 'react';
import { Button } from '../../shell.ts';
import { DeckHeadContext } from '../deck/deck-head.ts';

export function AskHead({
  title,
  closeLabel,
  onClose,
  tools,
}: {
  readonly title: string;
  /** What the X is called to a screen reader: where it goes. */
  readonly closeLabel: string;
  readonly onClose: () => void;
  /** The clock and "…", before the X. */
  readonly tools?: ReactNode;
}) {
  const deck = useContext(DeckHeadContext);
  const [whole, setWhole] = useState(false);
  return (
    <header className="fy-ask-head">
      <h1 className="fy-ask-page__title">
        <button
          aria-expanded={whole}
          className="fy-ask-head__title"
          data-whole={whole ? '' : undefined}
          onClick={() => setWhole(!whole)}
          title={title}
          type="button"
        >
          {title}
        </button>
      </h1>
      {deck === undefined ? null : (
        <p className="fy-ask-head__count" data-deck-count="" role="status">
          <span aria-hidden="true">{`${deck.at}/${deck.of}`}</span>
          <span className="sr-only">{`${deck.at} of ${deck.of}`}</span>
        </p>
      )}
      <div className="fy-ask-head__tools" inert={deck?.still}>
        {deck?.tools}
        {tools}
      </div>
      <Button
        aria-label={closeLabel}
        className="fy-ask-head__close"
        data-ask-close=""
        data-deck-close={deck === undefined ? undefined : ''}
        onClick={onClose}
        type="button"
        variant="quiet"
      >
        <X aria-hidden="true" size={20} />
      </Button>
    </header>
  );
}

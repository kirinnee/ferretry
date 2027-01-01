/**
 * THE HEAD OF AN OPEN ASK, ONE LINE: its topic (one line that slides to its end when it is too long, shown whole on a press), its number,
 * "…" and an X. Where it stands in its list (Previous, Next, "3 of 8"), Later, Skip and Menu are in the "…" menu on a phone; a wide screen keeps
 * the arrows beside the title. What else is to be said of the item stands in its text, which scrolls.
 */

import { plainWords } from '@ferretry/std';
import { X } from 'lucide-react';
import { type ReactNode, useContext, useEffect, useRef, useState } from 'react';
import { Button, ItemNumber, type ItemNumberFacts, type ItemNumberKind } from '../../shell.ts';
import { SlidingWords } from '../../components/sliding-words.tsx';
import { useHeadOver } from '../../hooks/use-head-over.ts';
import { DeckHeadContext } from '../deck/deck-head.ts';
import { AskSteps } from './ask-steps.tsx';

export function AskHead({
  title: written,
  asWritten = false,
  number,
  closeLabel,
  onClose,
  tools,
  whole: shownWhole = false,
}: {
  readonly title: string;
  /** The item's number (`^A12`), small and pale after the title; none where the page has no item. */
  readonly number?: {
    readonly kind: ItemNumberKind;
    readonly text: string;
    readonly facts?: ItemNumberFacts;
  };
  /** What the X is called to a screen reader: where it goes. */
  readonly closeLabel: string;
  readonly onClose: () => void;
  /** The clock and "…", before the X. */
  readonly tools?: ReactNode;
  /** The title of what somebody says yes to stands letter by letter: it may hold a branch, a path or a command. */
  readonly asWritten?: boolean;
  /** Shown whole from the start: a part of the page was left out because the title says it. */
  readonly whole?: boolean;
}) {
  const title = asWritten ? written : plainWords(written);
  const deck = useContext(DeckHeadContext);
  const [pressed, setPressed] = useState<boolean | null>(null);
  const whole = pressed ?? shownWhole;
  const head = useRef<HTMLElement>(null);
  useHeadOver(head);
  return (
    <header className="fy-ask-head" ref={head}>
      <div className="fy-ask-page__title">
        <h1 className="fy-ask-head__heading">
          <button
            aria-expanded={whole}
            className="fy-ask-head__title"
            data-whole={whole ? '' : undefined}
            onClick={() => setPressed(!whole)}
            title={title}
            type="button"
          >
            <SlidingWords title={title} />
          </button>
        </h1>
        {number === undefined ? null : (
          <ItemNumber
            {...(number.facts === undefined ? {} : { facts: number.facts })}
            kind={number.kind}
            text={number.text}
          />
        )}
      </div>
      {deck === undefined ? (
        <AskSteps />
      ) : (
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

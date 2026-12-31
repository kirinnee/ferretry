/**
 * THE TOPIC CARDS (the Topics page and a ferret's side panel): one card per open topic, the whole card the press that opens it. In it: the
 * topic's sign and name with its number small beside it, where it stands (or, with no status page, its premise in grey), and one quiet line:
 * what waits for the owner, decisions, when it last changed and (only on the Topics page) the ferret that leads it. A zero is left out.
 * Tokens only; the order (waiting first) is the daemon's.
 */
import { plainWords } from '@ferretry/std';
import { type TopicCard, topicReference } from '@ferretry/core-asks/contract/v2';
import { type ReactNode, useState } from 'react';
import { decisionWords, waitingWords } from '../lib/topic-cards.ts';
import { changedAgo } from '../lib/topic-model.ts';
import { ItemNumber, TopicMark } from '../shell.ts';
import { type ClosingLine, PlacedLine } from './topic-closing.tsx';

export function TopicCardList({
  cards,
  onOpen,
  now,
  leadName,
  onClose,
  closing,
}: {
  readonly cards: readonly TopicCard[];
  readonly onOpen: (topic: string) => void;
  /** A fixed clock for "Changed N min ago". */
  readonly now?: number | undefined;
  /** The ferret's name for a lead id; absent (the side panel) = no name on the card. */
  readonly leadName?: ((id: string) => string | undefined) | undefined;
  /** The press on "Close topic" in a card's "..."; absent = the card has no "...". */
  readonly onClose?: ((card: TopicCard, index: number) => void) | undefined;
  /** What was done to a card that stood in this list: its line is drawn in that card's place. */
  readonly closing?: ClosingLine | null | undefined;
}) {
  // The card whose small menu is open: one at a time.
  const [menu, setMenu] = useState<string | null>(null);
  const items: ReactNode[] = cards.map((card, position) => {
    const waiting = waitingWords(card.waiting);
    const lead = card.lead === null || leadName === undefined ? undefined : leadName(card.lead.id);
    const quiet = [decisionWords(card.decisions), changedAgo(card.changedAt, now ?? Date.now()), lead].filter(
      each => each !== undefined && each !== '',
    );
    return (
      <li
        className="fy-topic-card__item"
        key={card.id}
        onKeyDown={event => (event.key === 'Escape' ? setMenu(null) : undefined)}
      >
        <button
          className="fy-topic-card"
          data-topic-card={card.id}
          data-waiting={card.waiting > 0 ? '' : undefined}
          onClick={() => onOpen(card.id)}
          type="button"
        >
          <span className="fy-topic-card__head">
            <TopicMark size={16} />
            <span className="fy-topic-card__title">{plainWords(card.title)}</span>
            <ItemNumber
              facts={{ stands: 'Open', needsYou: card.waiting > 0 }}
              kind="topic"
              text={topicReference(card.id)}
              within
            />
          </span>
          {card.line === null ? null : (
            <span className="fy-topic-card__line" data-line={card.line.kind}>
              {card.line.text}
            </span>
          )}
          <span className="fy-topic-card__foot">
            {waiting === '' ? null : (
              <span className="fy-topic-card__waits" data-card-waits="">
                <span aria-hidden="true">?</span> {waiting}
              </span>
            )}
            {quiet.map(part => (
              <span key={part}>{part}</span>
            ))}
          </span>
        </button>
        {onClose === undefined ? null : (
          <>
            <button
              aria-expanded={menu === card.id}
              aria-haspopup="menu"
              aria-label={`More for ${card.title}`}
              className="fy-topic-card__more"
              data-topic-more={card.id}
              onClick={() => setMenu(open => (open === card.id ? null : card.id))}
              type="button"
            >
              …
            </button>
            {menu === card.id ? (
              <div className="fy-topic-card__menu" role="menu">
                <button
                  className="fy-topic-card__menu-item"
                  data-topic-close={card.id}
                  onClick={() => {
                    setMenu(null);
                    onClose(card, position);
                  }}
                  role="menuitem"
                  type="button"
                >
                  Close topic
                </button>
              </div>
            ) : null}
          </>
        )}
      </li>
    );
  });
  // The closed card is gone from the list: its line takes the place it had, so the eye is already there.
  if (closing?.index !== undefined)
    items.splice(Math.min(closing.index, items.length), 0, <PlacedLine key="closing-line" line={closing} />);
  return <ul className="fy-topic-cards">{items}</ul>;
}

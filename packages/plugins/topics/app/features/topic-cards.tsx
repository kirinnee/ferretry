/**
 * THE TOPIC CARDS (the Topics page and a ferret's side panel): one card per open topic, the whole card the press that opens it. In it: the
 * topic's sign and name with its number small beside it, where it stands (or, with no status page, its premise in grey), and one quiet line:
 * what waits for the owner, decisions, when it last changed and (only on the Topics page) the ferret that leads it. A zero is left out.
 * Tokens only; the order (waiting first) is the daemon's.
 */
import { type TopicCard, topicReference } from '@ferretry/core-asks/contract/v2';
import { decisionWords, waitingWords } from '../lib/topic-cards.ts';
import { changedAgo } from '../lib/topic-model.ts';
import { TopicMark } from '../shell.ts';

export function TopicCardList({
  cards,
  onOpen,
  now,
  leadName,
}: {
  readonly cards: readonly TopicCard[];
  readonly onOpen: (topic: string) => void;
  /** A fixed clock for "Changed N min ago". */
  readonly now?: number | undefined;
  /** The ferret's name for a lead id; absent (the side panel) = no name on the card. */
  readonly leadName?: ((id: string) => string | undefined) | undefined;
}) {
  return (
    <ul className="fy-topic-cards">
      {cards.map(card => {
        const waiting = waitingWords(card.waiting);
        const lead = card.lead === null || leadName === undefined ? undefined : leadName(card.lead.id);
        const quiet = [decisionWords(card.decisions), changedAgo(card.changedAt, now ?? Date.now()), lead].filter(
          each => each !== undefined && each !== '',
        );
        return (
          <li key={card.id}>
            <button
              className="fy-topic-card"
              data-topic-card={card.id}
              data-waiting={card.waiting > 0 ? '' : undefined}
              onClick={() => onOpen(card.id)}
              type="button"
            >
              <span className="fy-topic-card__head">
                <TopicMark size={16} />
                <span className="fy-topic-card__title">{card.title}</span>
                <span className="fy-topic-card__ref">{topicReference(card.id)}</span>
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
          </li>
        );
      })}
    </ul>
  );
}

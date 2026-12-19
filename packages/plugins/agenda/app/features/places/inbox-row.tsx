/**
 * ONE INBOX ROW: what it is, its topic as a chip (the chip opens the topic), how long ago, and the one answer it can give in
 * place, on its face, never behind a swipe. The tap on the row opens the ask's own page. The row holds no state: the place gives
 * the answer (once per tap) and says what the machine refused, because a row leaves the list the moment it is answered and a
 * refusal brings it back as a new row.
 */

import type { AskRow } from '../../../contract/index.ts';
import { askAge } from '../../lib/ask-time.ts';

export interface InboxRowProps {
  readonly row: AskRow;
  /** The ferret it is from, in words. */
  readonly from: string | undefined;
  /** The topic this row is on, when it is known. */
  readonly topic: AskRow | undefined;
  /** The answer to offer on the row's face, or `undefined` (it needs words or its own page). */
  readonly answer: { readonly key: string; readonly label: string } | undefined;
  /** What the machine said when it refused the last answer to this row. */
  readonly refused: string | undefined;
  readonly held: boolean;
  readonly onOpen: (row: AskRow) => void;
  readonly onOpenTopic: (topic: AskRow) => void;
  readonly onAnswer: (row: AskRow) => void;
}

export function InboxRow({ row, from, topic, answer, refused, held, onOpen, onOpenTopic, onAnswer }: InboxRowProps) {
  const acts = answer !== undefined && !held;
  return (
    <li
      className="fy-ask-row fy-inbox-row"
      data-ask={row.id}
      data-held={held ? '' : undefined}
      data-urgency={row.urgency}
    >
      <button className="fy-ask-row__open" onClick={() => onOpen(row)} type="button">
        <span className="fy-ask-row__title">{row.title}</span>
        {row.summary === undefined ? null : <span className="fy-ask-row__summary">{row.summary}</span>}
        <span className="fy-ask-row__meta">
          {from === undefined ? null : <span className="fy-ask-row__from">{from}</span>}
          <span className="fy-ask-row__age">{askAge(row.at)}</span>
        </span>
      </button>
      {topic === undefined && !acts ? null : (
        <div className="fy-inbox-row__foot">
          {topic === undefined ? (
            <span />
          ) : (
            <button
              className="kt-badge fy-topic-chip"
              data-topic-chip={topic.id}
              onClick={() => onOpenTopic(topic)}
              type="button"
            >
              {topic.title}
            </button>
          )}
          {acts ? (
            <button
              className="kt-btn kt-btn--sm"
              data-row-answer={answer.key}
              onClick={() => onAnswer(row)}
              type="button"
            >
              {answer.label}
            </button>
          ) : null}
        </div>
      )}
      {refused === undefined ? null : (
        <p className="fy-asks__status" data-row-refused="" role="alert">
          {refused}
        </p>
      )}
    </li>
  );
}

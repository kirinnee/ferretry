/**
 * ONE INBOX ROW: what it is, its topic as a chip (the chip opens the topic), how long ago, and the one answer it can give in
 * place, on its face, never behind a swipe. The tap on the row opens the ask's own page. The row holds no state: the place gives
 * the answer (once per tap) and says what the machine refused, because a row leaves the list the moment it is answered and a
 * refusal brings it back as a new row.
 *
 * An agenda on the owner's turn RESERVES its button's slot (a fixed size) before the round read arrives, so the button, or the
 * chip beside it, never moves the rows below it on a phone.
 */

import { summaryOf } from '../../lib/ask-view.ts';
import type { AskRow } from '../../../contract/index.ts';
import { askAge } from '../../lib/ask-time.ts';
import { menuGesture, RowStateBadge } from '../agenda/ask-row.tsx';
import type { RowMenuDoor } from '../agenda/row-menu.tsx';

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
  /** An agenda on the owner's turn: its answer button may arrive after the row is drawn, so its slot is held now. */
  readonly reserve: boolean;
  readonly onOpen: (row: AskRow) => void;
  readonly onOpenTopic: (topic: AskRow) => void;
  readonly onAnswer: (row: AskRow) => void;
  readonly menu: RowMenuDoor | undefined;
}

export function InboxRow({
  row,
  from,
  topic,
  answer,
  refused,
  held,
  reserve,
  onOpen,
  onOpenTopic,
  onAnswer,
  menu,
}: InboxRowProps) {
  const acts = answer !== undefined && !held;
  return (
    <li
      className="fy-ask-row fy-inbox-row"
      data-ask={row.id}
      data-held={held ? '' : undefined}
      data-urgency={row.urgency}
    >
      <button className="fy-ask-row__open" onClick={() => onOpen(row)} type="button" {...menuGesture(menu)}>
        <span className="fy-ask-row__title">{row.title}</span>
        {summaryOf(row) === undefined ? null : <span className="fy-ask-row__summary">{summaryOf(row)}</span>}
        <span className="fy-ask-row__meta">
          <RowStateBadge from={from} row={row} />
          {from === undefined ? null : <span className="fy-ask-row__from">{from}</span>}
          <span className="fy-ask-row__age">{askAge(row.at)}</span>
        </span>
      </button>
      {menu?.more}
      {topic === undefined && !acts && !reserve ? null : (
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
          {acts || reserve ? (
            <span className="fy-inbox-row__slot" data-row-slot="">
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
            </span>
          ) : null}
        </div>
      )}
      {refused === undefined ? null : (
        <p className="fy-asks__status" data-row-refused="" role="alert">
          {refused}
        </p>
      )}
      {menu?.below}
    </li>
  );
}

/**
 * ONE INBOX ROW, calm: the title (two lines at most), under it ONE quiet line ("Ferret-1 · 7m · Phone file speed": who, how long ago, the topic as plain
 * words that still open it), and at the row's right the one answer it can give (only a plain "Got it"; an item with more than one answer has no button, a press opens it) and the "…" menu, never behind a swipe. The state is not said on a row (the
 * filter above says it already) except where it is news: a row put away with its date, a closed one. An urgent row keeps its "!" mark. The tap on the
 * row opens the ask's own page. The row holds no state: the place gives the answer (once per tap) and says what the machine refused, because a row
 * leaves the list the moment it is answered and a refusal brings it back as a new row.
 */

import { plainWords } from '@ferretry/std';
import { askReference } from '@ferretry/core-asks/contract/v2';
import type { AskRow } from '../../../contract/index.ts';
import { askAge } from '../../lib/ask-time.ts';
import { askNumberFacts } from '../../lib/number-facts.ts';
import { repeats } from '../../lib/ask-view.ts';
import { rowState } from '../../lib/row-state.ts';
import { ItemNumber } from '../../shell.ts';
import { menuGesture, RowStateBadge } from '../agenda/ask-row.tsx';
import type { RowMenuDoor } from '../agenda/row-menu.tsx';

export interface InboxRowProps {
  readonly row: AskRow;
  /** The ferret it is from, in words. */
  readonly from: string | undefined;
  /** Under Done, who answered when it was not the owner, in words ("answered by Mira"). */
  readonly answeredBy?: string | undefined;
  /** The topic this row is on, when it is known. */
  readonly topic: AskRow | undefined;
  /** The answer to offer on the row's face, or `undefined` (it needs words or its own page). */
  readonly answer: { readonly key: string; readonly label: string } | undefined;
  /** What the machine said when it refused the last answer to this row. */
  readonly refused: string | undefined;
  readonly held: boolean;
  /** What a row that is put off waits for, in words ("pull request 41 is merged"); its page names the last time too. */
  readonly waitsFor?: string | undefined;
  readonly onOpen: (row: AskRow) => void;
  readonly onOpenTopic: (topic: AskRow) => void;
  readonly onAnswer: (row: AskRow) => void;
  readonly menu: RowMenuDoor | undefined;
}

/** A move the owner picked, in the place of its question: what the computer does now, and nothing to press. */
export function MovingRow({ row, words }: { readonly row: AskRow; readonly words: string }) {
  return (
    <li className="fy-ask-row fy-inbox-row" data-ask={row.id} data-moving="" data-urgency={row.urgency}>
      <div className="fy-inbox-row__main">
        <span className="fy-ask-row__head" role="status">
          <span className="fy-ask-row__title">{words}</span>
        </span>
      </div>
    </li>
  );
}

export function InboxRow({
  row,
  from,
  answeredBy,
  topic,
  answer,
  refused,
  held,
  waitsFor,
  onOpen,
  onOpenTopic,
  onAnswer,
  menu,
}: InboxRowProps) {
  const acts = answer !== undefined && !held;
  // The topic's name is left out when the item's own title says it: the row would say it twice.
  const topicWord = topic !== undefined && !repeats(topic.title, [row.title]) ? topic : undefined;
  // UNDER DONE nothing stands before the row and every row begins at one place: what became of it is said at the END of the quiet line, in words
  // ("Nova · 20m · answered", "… · not needed", "… · answered by Mira"). A notice that only told is over once it was seen, also while its raiser
  // keeps it open: "seen", never "answered". The badge is only for a row that is put away (a date).
  const ended = row.state !== 'open' || row.noticeAs === 'seen';
  const over = ended ? (answeredBy ?? rowState(row, from).words.toLowerCase()) : undefined;
  const state = !ended && row.snoozedUntil !== undefined;
  return (
    <li
      className="fy-ask-row fy-inbox-row"
      data-ask={row.id}
      data-held={held ? '' : undefined}
      // A notice that only tells: seen once it was really on the screen (`use-seen-notices.ts`).
      data-told={row.noticeAs === 'told' && !held ? row.version : undefined}
      data-urgency={row.urgency}
    >
      <div className="fy-inbox-row__main">
        <button className="fy-ask-row__open" onClick={() => onOpen(row)} type="button" {...menuGesture(menu)}>
          <span className="fy-ask-row__head">
            <span className="fy-ask-row__title">{row.type === 'permission' ? row.title : plainWords(row.title)}</span>
            <ItemNumber facts={askNumberFacts(row, from)} kind="ask" text={askReference(row.id)} within />
          </span>
        </button>
        <span className="fy-ask-row__meta fy-inbox-row__meta">
          {state ? <RowStateBadge from={from} row={row} waitsFor={waitsFor} /> : null}
          {from === undefined ? null : <span className="fy-ask-row__from">{from}</span>}
          <span className="fy-ask-row__age">{askAge(row.at)}</span>
          {over === undefined ? null : (
            <span
              className="fy-ask-row__by"
              data-answered-by={answeredBy === undefined ? undefined : ''}
              data-row-over=""
            >
              {over}
            </span>
          )}
          {topicWord === undefined ? null : (
            <button
              className="fy-topic-text"
              data-topic-chip={topicWord.id}
              onClick={() => onOpenTopic(topicWord)}
              type="button"
            >
              {plainWords(topicWord.title)}
            </button>
          )}
        </span>
      </div>
      {acts ? (
        <span className="fy-inbox-row__slot" data-row-slot="">
          {answer !== undefined ? (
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
      {menu?.more}
      {refused === undefined ? null : (
        <p className="fy-asks__status" data-row-refused="" role="alert">
          {refused}
        </p>
      )}
      {menu?.below}
    </li>
  );
}

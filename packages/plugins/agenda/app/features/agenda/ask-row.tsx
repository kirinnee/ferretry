/** ONE ROW OF THE AGENDA (G1): a summary row (≤ 512 B) as a line: what it is, who it is from, how long ago. A tap opens the ask. */

import type { AskRow } from '../../../contract/index.ts';
import { askAge, pacificMoment } from '../../lib/ask-time.ts';
import { boardOf } from '../../lib/ask-answer.ts';

const KIND_LABEL: Readonly<Record<AskRow['type'], string>> = {
  task: 'To do',
  yesno: 'Yes or no',
  permission: 'Permission',
  choice: 'Choice',
  review: 'Review',
  notice: 'Notice',
  reply: 'Question',
  form: 'Form',
  input: 'Secure entry',
  topic: 'Topic',
  agenda: 'Agenda',
};

/** The words that say where a row stands beside its title. */
const standing = (row: AskRow): string | undefined =>
  row.waiting === 'snoozed' && row.snoozedUntil !== undefined
    ? `Snoozed until ${pacificMoment(row.snoozedUntil)}`
    : undefined;

export function AskRowView({
  row,
  from,
  onOpen,
  held = false,
}: {
  readonly row: AskRow;
  /** The ferret it is from, in words (its callsign), or `undefined` for the machine's own. */
  readonly from: string | undefined;
  readonly onOpen: (row: AskRow, ferret: string) => void;
  /** Drawn from what this device held: read-only until the machine has answered. */
  readonly held?: boolean;
}) {
  const note = standing(row);
  return (
    <li className="fy-ask-row" data-ask={row.id} data-urgency={row.urgency} data-held={held ? '' : undefined}>
      <button className="fy-ask-row__open" onClick={() => onOpen(row, boardOf(row))} type="button">
        <span className="fy-ask-row__title">{row.title}</span>
        {row.summary === undefined || row.summary.trim() === row.title.trim() ? null : (
          <span className="fy-ask-row__summary">{row.summary}</span>
        )}
        <span className="fy-ask-row__meta">
          <span className="fy-ask-row__kind">{KIND_LABEL[row.type]}</span>
          {from === undefined ? null : <span className="fy-ask-row__from">{from}</span>}
          {note === undefined ? null : <span className="fy-ask-row__note">{note}</span>}
          <span className="fy-ask-row__age">{askAge(row.at)}</span>
        </span>
      </button>
    </li>
  );
}

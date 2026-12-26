/**
 * ONE ROW OF THE AGENDA (G1): a summary row (≤ 512 B) as a card: where it stands, what it is, who it is from, how long ago. A tap opens the
 * ask; its menu (`row-menu.tsx`) opens from "…", a right-click or a held finger.
 */

import { summaryOf } from '../../lib/ask-view.ts';
import type { AskRow } from '../../../contract/index.ts';
import { askAge } from '../../lib/ask-time.ts';
import { boardOf } from '../../lib/ask-answer.ts';
import { rowState } from '../../lib/row-state.ts';
import type { RowMenuDoor } from './row-menu.tsx';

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

/** Where the row stands, as a badge in words. */
export function RowStateBadge({ row, from }: { readonly row: AskRow; readonly from: string | undefined }) {
  const { words, tone } = rowState(row, from);
  return (
    <span className="kt-badge fy-ask-row__state" data-row-state="" data-tone={tone}>
      {words}
    </span>
  );
}

/** What a row's own button takes from its menu: the same three gestures as a ferret's row. */
export const menuGesture = (menu: RowMenuDoor | undefined) =>
  menu === undefined
    ? {}
    : {
        onClickCapture: menu.gesture.onClickCapture,
        onContextMenu: menu.gesture.onContextMenu,
        onKeyDown: menu.gesture.onMenuKey,
        onPointerCancel: menu.gesture.onPointerEnd,
        onPointerDown: menu.gesture.onPointerDown,
        onPointerMove: menu.gesture.onPointerMove,
        onPointerUp: menu.gesture.onPointerEnd,
      };

export function AskRowView({
  row,
  from,
  onOpen,
  held = false,
  menu,
}: {
  readonly row: AskRow;
  /** The ferret it is from, in words (its callsign), or `undefined` for the machine's own. */
  readonly from: string | undefined;
  readonly onOpen: (row: AskRow, ferret: string) => void;
  /** Drawn from what this device held: read-only until the machine has answered. */
  readonly held?: boolean;
  readonly menu?: RowMenuDoor | undefined;
}) {
  return (
    <li className="fy-ask-row" data-ask={row.id} data-urgency={row.urgency} data-held={held ? '' : undefined}>
      <button
        className="fy-ask-row__open"
        onClick={() => onOpen(row, boardOf(row))}
        type="button"
        {...menuGesture(menu)}
      >
        <span className="fy-ask-row__title">{row.title}</span>
        {summaryOf(row) === undefined ? null : <span className="fy-ask-row__summary">{summaryOf(row)}</span>}
        <span className="fy-ask-row__meta">
          <RowStateBadge from={from} row={row} />
          <span className="fy-ask-row__kind">{KIND_LABEL[row.type]}</span>
          {from === undefined ? null : <span className="fy-ask-row__from">{from}</span>}
          <span className="fy-ask-row__age">{askAge(row.at)}</span>
        </span>
      </button>
      {menu?.more}
      {menu?.below}
    </li>
  );
}

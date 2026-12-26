/** What the rows of the Agenda share: the badge that says where a row stands, and the gestures that open its menu (`row-menu.tsx`). */

import type { AskRow } from '../../../contract/index.ts';
import { rowState } from '../../lib/row-state.ts';
import type { RowMenuDoor } from './row-menu.tsx';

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

/**
 * THE BOARD'S VIEW SWITCH: `Board | List`, the two ways to read the board, and a "More views" menu that holds Tree,
 * Dependencies and Archive (quieter: they are visits, not the way a device reads its board).
 *
 * While one of the three is open the switch shows neither half chosen, the open view's name stands beside it, and a
 * cross goes back to the last of the two. It only draws and reports: the page decides what is written to the address and
 * what is remembered (`board-page.tsx`).
 */

import { ContextMenu, type MenuAnchor } from '@ferretry/app/ui';
import { MoreHorizontal, X } from 'lucide-react';
import { type ReactElement, useRef, useState } from 'react';
import {
  BOARD_VIEW_HINT,
  BOARD_VIEW_LABEL,
  type BoardViewId,
  OTHER_BOARD_VIEWS,
  type OtherBoardViewId,
} from '../lib/board-view.ts';
import type { BoardBase } from '../lib/board-view-memory.ts';

const BASES: readonly BoardBase[] = ['kanban', 'list'];
const MENU_MIN_WIDTH = 240;

export interface BoardViewSwitchProps {
  /** The view in force. */
  readonly view: BoardViewId;
  /** The half the cross goes back to while another view is open. */
  readonly base: BoardBase;
  /** A half was chosen: remembered, and the address's own view dropped. */
  readonly onBase: (base: BoardBase) => void;
  /** Tree, Dependencies or Archive was opened: the address only, nothing remembered. */
  readonly onOther: (view: OtherBoardViewId) => void;
}

const isOther = (view: BoardViewId): view is OtherBoardViewId => !BASES.includes(view as BoardBase);

export function BoardViewSwitch({ view, base, onBase, onOther }: BoardViewSwitchProps): ReactElement {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);
  const openMenu = (): void => {
    const rect = triggerRef.current?.getBoundingClientRect();
    setAnchor({ x: (rect?.right ?? MENU_MIN_WIDTH) - MENU_MIN_WIDTH, y: (rect?.bottom ?? 0) + 4 });
  };
  const other = isOther(view) ? view : null;
  return (
    <div className="fy-board__switch" data-board-view-switch={view}>
      <fieldset aria-label="Board view" className="fy-board__views">
        {BASES.map(option => (
          <button
            aria-pressed={view === option}
            className="fy-board__view"
            data-view-tab={option}
            key={option}
            onClick={() => onBase(option)}
            title={BOARD_VIEW_HINT[option]}
            type="button"
          >
            {BOARD_VIEW_LABEL[option]}
          </button>
        ))}
      </fieldset>
      {other === null ? null : (
        <span className="fy-board__other" data-board-other-view={other}>
          <span className="fy-board__other-name">{BOARD_VIEW_LABEL[other]}</span>
          <button
            aria-label={`Back to ${BOARD_VIEW_LABEL[base]}`}
            className="fy-board__other-back"
            data-board-view-back={base}
            onClick={() => onBase(base)}
            title={`Back to ${BOARD_VIEW_LABEL[base]}`}
            type="button"
          >
            <X aria-hidden="true" size={14} />
          </button>
        </span>
      )}
      <button
        aria-expanded={anchor !== null}
        aria-haspopup="menu"
        aria-label="More views"
        className="fy-board__more"
        data-board-more-views=""
        onClick={openMenu}
        ref={triggerRef}
        title="Tree, Dependencies and Archive"
        type="button"
      >
        <MoreHorizontal aria-hidden="true" size={16} />
      </button>
      <ContextMenu
        anchor={anchor ?? { x: 0, y: 0 }}
        ariaLabel="More views"
        items={OTHER_BOARD_VIEWS.map(option => ({
          key: option,
          label: BOARD_VIEW_LABEL[option],
          hint: BOARD_VIEW_HINT[option],
          checked: view === option,
          onSelect: () => onOther(option),
        }))}
        onClose={() => setAnchor(null)}
        open={anchor !== null}
        triggerRef={triggerRef}
      />
    </div>
  );
}

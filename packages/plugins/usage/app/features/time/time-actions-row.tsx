/**
 * "OPEN TIME" IN A FERRET'S ACTIONS ▾ MENU (`panels['time-row']`, slot `ferrets.actions-row`), beside "Open Context". Time is an
 * instance tab, opened from "+" or from here: the row brings this ferret's Time on screen through its workspace. It draws
 * nothing itself, and is offered only where the workspace around the menu is on this ferret and places the panel.
 */
import { useFerretWorkspace } from '@ferretry/app';
import { isActionsRowSlotProps } from '@ferretry/core-ferrets/contract';
import type { PanelProps } from '@ferretry/kernel/manifest';
import { useEffect } from 'react';

const OPEN_TIME_ROW_ID = 'open-time';
/** The id the manifest declares for the Time view on `ferret.side`. */
export const TIME_PANEL_ID = 'time';

export function TimeActionsRow(props: PanelProps): null {
  const slot = isActionsRowSlotProps(props) ? props : null;
  const workspace = useFerretWorkspace();
  const ferret = slot?.ferret;
  const offer = slot?.offer;
  const showPanel =
    workspace !== null && workspace.ferret === ferret && workspace.shows(TIME_PANEL_ID)
      ? workspace.showPanel
      : undefined;
  useEffect(() => {
    if (offer === undefined) return;
    if (showPanel === undefined) {
      offer(OPEN_TIME_ROW_ID, null);
      return;
    }
    offer(OPEN_TIME_ROW_ID, {
      kind: 'run',
      id: OPEN_TIME_ROW_ID,
      label: 'Open Time',
      group: 'ferret',
      order: 61,
      detail: 'where the time went',
      run: () => showPanel(TIME_PANEL_ID),
    });
    return () => offer(OPEN_TIME_ROW_ID, null);
  }, [offer, showPanel]);
  return null;
}

/**
 * "OPEN CONTEXT" IN A FERRET'S ACTIONS ▾ MENU (`panels['context-row']`, slot `ferrets.actions-row`). Context is an instance
 * tab, opened from "+" or from here, never a fixed tab: the row brings this ferret's Context on screen through its
 * workspace, as Conversation's "Queue…" row does for the queue. It draws nothing itself, and is offered only where the
 * workspace around the menu is on this ferret and places the panel (a layout that left it out keeps no row that would
 * bring nothing on screen).
 */
import { useFerretWorkspace } from '@ferretry/app';
import { isActionsRowSlotProps } from '@ferretry/core-ferrets/contract';
import type { PanelProps } from '@ferretry/kernel/manifest';
import { useEffect } from 'react';

export const OPEN_CONTEXT_ROW_ID = 'open-context';
/** The id the manifest declares for the Context view on `ferret.side`. */
export const CONTEXT_PANEL_ID = 'context';

export function ContextActionsRow(props: PanelProps): null {
  const slot = isActionsRowSlotProps(props) ? props : null;
  const workspace = useFerretWorkspace();
  const ferret = slot?.ferret;
  const offer = slot?.offer;
  const showPanel =
    workspace !== null && workspace.ferret === ferret && workspace.shows(CONTEXT_PANEL_ID)
      ? workspace.showPanel
      : undefined;
  useEffect(() => {
    if (offer === undefined) return;
    if (showPanel === undefined) {
      offer(OPEN_CONTEXT_ROW_ID, null);
      return;
    }
    offer(OPEN_CONTEXT_ROW_ID, {
      kind: 'run',
      id: OPEN_CONTEXT_ROW_ID,
      label: 'Open Context',
      group: 'ferret',
      order: 60,
      detail: 'where the tokens went',
      run: () => showPanel(CONTEXT_PANEL_ID),
    });
    return () => offer(OPEN_CONTEXT_ROW_ID, null);
  }, [offer, showPanel]);
  return null;
}

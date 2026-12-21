/**
 * "OPEN PACK" IN THE FERRET'S MENU (`panels['pack-row']`, slot `ferrets.actions-row`). Packs owns the Pack view, so its row is
 * Packs' too: the panel draws nothing, it offers the row while the menu is open and asks the workspace to show the Pack tab
 * (the same request Info makes), which opens it as an instance tab if it is not open yet and goes to it if it is.
 */
import { type ActionsRowOffer, isActionsRowSlotProps } from '@ferretry/core-ferrets/contract';
import type { AppComponent, PanelProps } from '@ferretry/kernel/manifest';
import { useEffect } from 'react';
import type { PacksClient } from '../lib/client.ts';
import { daemonOfClient, requestSidePanel } from '../ui.ts';

export const PACK_ROW_ID = 'pack-open';
export const PACK_PANEL_ID = 'pack';

export const createPanel = (client: PacksClient): AppComponent<PanelProps> =>
  function PackRowPanel(props: PanelProps): null {
    const slot = isActionsRowSlotProps(props) ? props : null;
    const ferret = slot?.ferret;
    const offer = slot?.offer;
    useEffect(() => {
      if (ferret === undefined || offer === undefined) return;
      const row: ActionsRowOffer = {
        kind: 'run',
        id: PACK_ROW_ID,
        label: 'Open Pack',
        group: 'ferret',
        order: 35,
        detail: 'sub-ferrets as a tree',
        run: () => requestSidePanel({ daemon: daemonOfClient(client), ferret, panelId: PACK_PANEL_ID }),
      };
      offer(PACK_ROW_ID, row);
      return () => offer(PACK_ROW_ID, null);
    }, [ferret, offer]);
    return null;
  };

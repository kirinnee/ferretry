/**
 * THE ONE CLOSE of the browser panel: the page list's ✕ (and the workspace tab's ×, when pages are tabs) call
 * `requestClose`. It asks ONCE and only when a ferret is driving the page or opened it (`browserPageCloseAsk`); any other
 * page closes at once. A page that ended elsewhere is only forgotten here — it is already gone on the daemon.
 * The shared dialog's `element` is drawn once by the panel.
 */
import { useCloseSurfaceAsk } from '@ferretry/app';
import type { ReactNode } from 'react';
import type { BrowserPageSummary } from '../../../contract/wire/browser.ts';
import { browserPageCloseAsk } from '../../lib/browser-close-ask.ts';
import type { SessionBrowser } from './use-session-browser.ts';

export interface BrowserPageClose {
  /** `true`: the page is gone (closed, or an ended one cleared). `false`: kept, or the daemon refused. */
  readonly requestClose: (page: BrowserPageSummary, asked?: boolean) => Promise<boolean>;
  readonly element: ReactNode;
}

export function useBrowserPageClose(
  pages: Pick<SessionBrowser, 'act' | 'ended' | 'clearEnded'>,
  driverFor: (page: BrowserPageSummary) => { readonly name: string } | null,
): BrowserPageClose {
  const closeAsk = useCloseSurfaceAsk();
  const requestClose = async (page: BrowserPageSummary, asked = false): Promise<boolean> => {
    if (pages.ended.some(gone => gone.id === page.id)) {
      pages.clearEnded(page.id);
      return true;
    }
    const request = asked ? undefined : browserPageCloseAsk(page, driverFor(page));
    if (request !== undefined && !(await closeAsk.ask(request))) return false;
    return (await pages.act({ action: 'close-page', pageId: page.id })) !== null;
  };
  return { requestClose, element: closeAsk.element };
}

/**
 * WHEN CLOSING A BROWSER PAGE ASKS, AND WHAT IT SAYS (owner ruling, 18 Dec 2026: ask ONCE, only when something is using it).
 *
 * A page is in use when a ferret is driving it right now, or when a ferret opened it (the daemon stamps `ownerSessionId`
 * on a page an agent opened). A page the person opened for themselves closes at once (an ended page is only cleared, never asked about). This
 * file is the ONE seam the panel's close paths call — the page list's ✕ today, the workspace tab's × when pages are tabs.
 */
import type { CloseAskRequest } from '@ferretry/app';
import type { BrowserPageSummary } from '../../contract/wire/browser.ts';
import { remotePageLabel } from './remote-browser.ts';

/** An agent acting on a page right now, by the name a person calls it. */
interface Driver {
  readonly name: string;
}

/** The ask for closing `page`, or `undefined` when it closes without one. */
export function browserPageCloseAsk(page: BrowserPageSummary, driver: Driver | null): CloseAskRequest | undefined {
  const name = driver?.name ?? page.ownerName;
  if (driver === null && page.ownerSessionId === undefined) return undefined;
  const who = name ?? 'A ferret';
  return {
    key: `browser:${page.id}`,
    title: `Close ${page.name ?? remotePageLabel(page)}?`,
    message:
      driver === null
        ? `${who} opened this page. Closing it ends what ${who} is doing there.`
        : `${who} is using this page. Closing it ends what ${who} is doing there.`,
  };
}

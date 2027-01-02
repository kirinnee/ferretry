/**
 * WHEN CLOSING A BROWSER PAGE ASKS, AND WHAT IT SAYS (owner ruling, 18 Dec 2026: ask ONCE, only when something is using it).
 *
 * A page is in use when a ferret is driving it right now, or when the daemon attests that a ferret opened it
 * (`openedBy.by === 'agent'`). `ownerSessionId` is NOT that fact: the daemon stamps it on EVERY page it lists for a session,
 * the person's own included. A page the person opened for themselves closes at once (an ended page is only cleared, never asked about). This
 * file is the ONE seam the panel's close paths call — the page list's ✕ today, the workspace tab's × when pages are tabs.
 */
import type { CloseAskRequest } from '@ferretry/app';
import type { BrowserPageSummary } from '../../contract/wire/browser.ts';
import { remotePageLabel, withComputer } from './remote-browser.ts';

/** An agent acting on a page right now, by the name a person calls it. */
interface Driver {
  readonly name: string;
}

/** The ask for closing `page`, or `undefined` when it closes without one. */
export function browserPageCloseAsk(page: BrowserPageSummary, driver: Driver | null): CloseAskRequest | undefined {
  const name = driver?.name ?? page.ownerName;
  const openedByAgent = page.openedBy?.by === 'agent';
  if (driver === null && !openedByAgent) return undefined;
  const who = name ?? 'A ferret';
  return {
    key: `browser:${page.id}`,
    title: `Close ${withComputer(page.name ?? remotePageLabel(page), page)}?`,
    message:
      driver === null
        ? `${who} opened this page. Closing it ends what ${who} is doing there.`
        : `${who} is using this page. Closing it ends what ${who} is doing there.`,
  };
}

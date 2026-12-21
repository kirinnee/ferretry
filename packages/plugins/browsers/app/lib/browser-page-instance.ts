/**
 * WHAT A BROWSER PAGE SAYS ABOUT ITSELF AS A TAB: the instance the Browser panel registers with the shell for each page
 * (`PanelInstance`), so the tab row shows who opened it and whether a ferret is using it. Pure: the daemon's page facts and the
 * control driver go in, one instance comes out.
 *
 * "In use" is the one rule the close ask shares: a ferret is driving the page right now, or the daemon attests a ferret opened
 * it (`openedBy.by === 'agent'`). `ownerSessionId` is NOT that fact: the daemon stamps it on every page it lists for a session,
 * the person's own included.
 */
import type { PanelInstance } from '@ferretry/kernel/manifest';
import type { BrowserPageSummary } from '../../contract/wire/browser.ts';
import { browserPageLabel } from '../features/browser/browser-surface-list.tsx';

/** An agent acting on a page right now, by the name a person calls it. */
interface Driver {
  readonly name: string;
}

/** Who opened the page, by name: the agent (named when the daemon names it), or "You". Nobody when the daemon cannot say. */
const openerOf = (page: BrowserPageSummary, driver: Driver | null): string | undefined => {
  if (page.openedBy?.by === 'agent') return page.ownerName ?? driver?.name ?? 'A ferret';
  return page.openedBy?.by === 'human' ? 'You' : undefined;
};

/** `ended`: the page closed elsewhere and the panel keeps its last view until the reader clears it (its × is only a clear). */
export const browserPageInstance = (page: BrowserPageSummary, driver: Driver | null, ended = false): PanelInstance => {
  const opener = openerOf(page, driver);
  return {
    id: page.id,
    label: browserPageLabel(page),
    ...(opener === undefined ? {} : { opener }),
    state: ended ? 'ended' : 'running',
    inUse: !ended && (driver !== null || page.openedBy?.by === 'agent'),
  };
};

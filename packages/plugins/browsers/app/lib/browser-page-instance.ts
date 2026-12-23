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

/**
 * What the page is doing, from what the panel already reads: a challenge the page shows (a check only a person can pass) or a
 * question the ferret asked the person is `needs-you`; the page itself reporting an error is `error`; a ferret driving it is
 * `working`; otherwise `idle`.
 */
export interface PageFacts {
  /** The ferret asked the person something about this page and waits. */
  readonly asking?: boolean;
  /** The page's own load failed (the daemon's `pageState: 'error'`, for the page on show). */
  readonly failed?: boolean;
  /** A ferret opened the page and nobody has looked at it yet (`unseen-pages.ts`): the tab says "new" until it is selected. */
  readonly fresh?: boolean;
}

/** Why a page is drawn with the globe, in a short sentence for its tab's tooltip (the daemon's reason, never the page's words). */
const ICON_NOTES: Readonly<Record<NonNullable<BrowserPageSummary['faviconWhy']>, string>> = {
  none: 'no page icon (the page names none)',
  'too-large': 'page icon not shown: over 8 KiB',
  unsupported:
    'page icon not shown: not a PNG, ICO, JPEG or WebP picture of 256 px or less (an SVG is drawn only where the page’s own policy lets an image be drawn)',
  unavailable: 'page icon could not be read',
};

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
export const browserPageInstance = (
  page: BrowserPageSummary,
  driver: Driver | null,
  ended = false,
  facts: PageFacts = {},
): PanelInstance => {
  const opener = openerOf(page, driver);
  const status: PanelInstance['status'] =
    facts.failed === true
      ? 'error'
      : page.challenge !== undefined || facts.asking === true
        ? 'needs-you'
        : facts.fresh === true
          ? 'new'
          : driver !== null
            ? 'working'
            : 'idle';
  return {
    id: page.id,
    label: browserPageLabel(page),
    ...(opener === undefined ? {} : { opener }),
    state: ended ? 'ended' : 'running',
    inUse: !ended && (driver !== null || page.openedBy?.by === 'agent'),
    status,
    glyph: 'browser',
    ...(page.favicon === undefined ? {} : { favicon: page.favicon }),
    ...(page.favicon !== undefined || page.faviconWhy === undefined ? {} : { iconNote: ICON_NOTES[page.faviconWhy] }),
  };
};

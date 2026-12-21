/** What the MCP Registry row says. One sentence each, in the words the person reads. */
import type { McpRegistryStatus } from '../../contract/index.ts';

export const ROW_TITLE = 'MCP Registry';

/** Before the person says yes: what it is, and what it costs. */
export const BEFORE_ADDING =
  'Public list of MCP servers. Not signed by a person. First download about 90 MB, then small updates.';

/** The will-install list for this row: what it offers, by kind, then real names from one first look at the list. */
export const OFFERS_HEADING = 'It offers MCP servers from many publishers.';
export const OFFERS_KIND = 'MCP server';
export const OFFERS_DETAIL = 'Each one is reviewed in full before anything installs.';
/** Said over the names: adding reads the whole list, so what is shown is a sample, not the catalog added. */
export const OFFERS_NOTE = 'A first look at what this list offers today; it can change.';
export const OFFERS_LOADING = 'Reading what it offers…';
export const OFFERS_UNAVAILABLE = 'The list could not be read just now. You can still add it; it is read again after.';
export const OFFERS_MORE = 'And more. Only the first few are shown.';

export const ADD_LABEL = 'Add';
export const REMOVE_LABEL = 'Remove';
export const REMOVE_HINT = 'Hides its servers from Find at once and deletes what was read.';
const FAILED_AGAIN = 'It tries again by itself.';

/** The count the way a person reads it: "97,961 servers". */
export const serversOf = (rows: number): string =>
  `${rows.toLocaleString('en-US')} ${rows === 1 ? 'server' : 'servers'}`;

/** The one line under the title, by where the list stands. */
export function lineOf(status: McpRegistryStatus): string {
  switch (status.state) {
    case 'off':
      return BEFORE_ADDING;
    case 'reading':
      return status.rows === 0
        ? 'Reading the list for the first time. It goes on if you leave this page.'
        : `Reading the list: ${serversOf(status.rows)} so far. It goes on if you leave this page.`;
    case 'on':
      return status.readAt === undefined
        ? serversOf(status.rows)
        : `${serversOf(status.rows)} · last read ${new Date(status.readAt).toLocaleString()}`;
    case 'failed':
      return `${status.note ?? 'The last read did not work.'} ${FAILED_AGAIN}`;
  }
}

export const BADGE_OF = { off: '', reading: 'Reading', on: 'On', failed: 'Failed' } as const;
export const TONE_OF = { off: '', reading: 'accent', on: 'ok', failed: 'err' } as const;

/** What a switch that did not go through says. */
export const SWITCH_FAILED = 'That did not go through. Try again.';

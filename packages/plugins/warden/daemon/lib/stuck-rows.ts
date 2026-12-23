import { ferretInTitle } from '@ferretry/core-asks/contract/v2';
import { zonedWords } from '@ferretry/std';
import { MAX_AGENDA_DETAIL_LENGTH } from './protocol.ts';

/** The zone the owner reads times in where this plugin has no `reportedTimeZone()`. */
const OWNER_ZONE = 'America/Los_Angeles';

/** A ferret id inside a line, as `ferretInTitle` knows its shape: `mxko2u9z-c3d4b16d`. */
const ID_IN_PARENS = /\s*\([a-z0-9]{8}-[0-9a-f]{8}\)/gu;

/** An instant as the owner reads it, with the day (`Wed, Dec 23, 8:10 AM PST`); the text as it is when it is no instant. */
function sinceWords(since: string): string {
  const ms = Date.parse(since);
  return Number.isFinite(ms) ? zonedWords(ms, OWNER_ZONE, true) : since;
}

/** The ferret a row names: its callsign, `A ferret` when it has none. */
export const rowName = (title: string): string => ferretInTitle(title);

/**
 * One row of the "unsent message" notice, from the line the sweep stored (`who: send <id> stuck since <time> — <what the Enter did>`):
 * the name, since when in the owner's zone, and what the Enter did. Ids are left out. A line of another shape is kept, ids hidden.
 */
export function unsentRow(title: string, line: string, since: string): string {
  const outcome = line.split(' — ').at(-1);
  if (outcome === undefined || outcome === line) return `${rowName(title)}: ${hideIds(line)}`;
  return `${rowName(title)}: unsent since ${sinceWords(since)}. ${outcome.trim()}.`;
}

/**
 * One row of the "stuck messages" notice, from the line the sweep stored (`who: N messages waiting, oldest Mm past due — <cause> (send <id>);
 * the safe re-check did not move it`): the name, how many wait and since when, and why. The send id is left out.
 */
export function waitingRow(title: string, line: string): string {
  const colon = line.indexOf(': ');
  const rest = colon < 0 ? line : line.slice(colon + 2);
  const plain = rest
    .replace(/\s*\(send [^)]*\)/u, '')
    .replace(/;\s*the safe re-check did not move it\s*$/u, '')
    .replace(/oldest (\d+)m past due/u, 'oldest $1 min late');
  return `${rowName(title)}: ${hideIds(plain)}`;
}

/** A ferret id written in plain words is not the owner's: put it in backticks, where an id belongs. */
function hideIds(text: string): string {
  return text.replaceAll(ID_IN_PARENS, '').replaceAll(/\b[a-z0-9]{8}-[0-9a-f]{8}\b/gu, id => `\`${id}\``);
}

/**
 * The details: the lines that open them, then as many whole rows as fit an item. Rows left out (for length, or because the caller
 * listed only some of `total`) are counted on a last line, `…and 5 more.`, which always has room and is never itself cut.
 */
export function fitDetail(head: readonly string[], rows: readonly string[], total: number = rows.length): string {
  const room = (line: string): number => line.length + 1;
  const base = head.reduce((sum, line) => sum + room(line), 0);
  let shown = 0;
  let used = base;
  for (const row of rows) {
    // Room for the closing line is kept unless this row is the last one there is and fits whole.
    const last = shown + 1 === total;
    const reserve = last ? 0 : room(`…and ${total - shown - 1} more.`);
    if (used + room(row) + reserve > MAX_AGENDA_DETAIL_LENGTH) break;
    used += room(row);
    shown += 1;
  }
  const more = total > shown ? [`…and ${total - shown} more.`] : [];
  return [...head, ...rows.slice(0, shown), ...more].join('\n');
}

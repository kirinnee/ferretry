import { ASK_REFERENCE_SIGIL } from '@ferretry/core-asks/contract/v2';
import type { WorkAskKind, WorkHit, WorkKind, WorkSearchResponse } from '../../../contract/index.ts';

/**
 * The hits as a model reads them (today's `search_work` MCP rendering): one line each, with its reference, kind,
 * standing, title, then the matching line. The CLI has its own aligned rendering; this is the agent tool's text.
 */

const MATCH_WIDTH = 100;

const flat = (text: string): string => text.replace(/\s+/gu, ' ').trim();

const clip = (text: string, width: number): string => (text.length <= width ? text : `${text.slice(0, width - 1)}…`);

/** How a hit is cited: `&F303` for a card, `^A3` for an ask. */
const hitReference = (hit: WorkHit): string => `${hit.kind === 'card' ? '&' : ASK_REFERENCE_SIGIL}${hit.id}`;

/** The matching line of a hit, when it says something the title does not. */
function matchLine(hit: WorkHit): string {
  if (hit.match.field === 'id' || hit.match.field === 'title') return '';
  const line = flat(hit.match.line);
  return line === '' || line === flat(hit.title) ? '' : clip(line, MATCH_WIDTH);
}

function renderOlderHidden(olderHidden: number | undefined, retry: string): string[] {
  if (olderHidden === undefined || olderHidden < 1) return [];
  const noun = olderHidden === 1 ? 'older closed item' : 'older closed items';
  return [`${String(olderHidden)} ${noun} hidden — ${retry}`];
}

/** What an empty answer says, naming the kind the person asked about. */
function renderNoMatch(query: string, kind: WorkKind | WorkAskKind | undefined, partial: boolean): string {
  const subject =
    kind === 'card'
      ? 'tasks'
      : kind === 'ask'
        ? 'asks'
        : kind === 'topic'
          ? 'topics'
          : kind === 'agenda'
            ? 'agendas'
            : 'tasks or asks';
  return partial ? `No ${subject} found for “${query}” yet.` : `No ${subject} match “${query}”.`;
}

/** What an answer that ran out of time says: what it holds is only what was read before. */
const renderPartial = (partial: boolean | undefined, building: boolean | undefined): string[] => [
  ...(building === true
    ? [
        'The index is still being built (a one-time job after an upgrade): the tasks are not searched yet. Try again in a moment.',
      ]
    : []),
  ...(partial === true && building !== true
    ? [
        'The search ran out of time before every store answered: this is only what was read. Try again, or narrow it with kind or open.',
      ]
    : []),
];

export function renderSearch(
  query: string,
  kind: WorkKind | WorkAskKind | undefined,
  answer: WorkSearchResponse,
): string {
  const older = renderOlderHidden(answer.olderHidden, 'search_work again with all: true');
  const partial = renderPartial(answer.partial, answer.building);
  if (answer.hits.length === 0)
    return [renderNoMatch(query, kind, answer.partial === true), ...partial, ...older].join('\n');
  const lines = answer.hits.map(hit => {
    const match = matchLine(hit);
    const owner = hit.kind === 'ask' ? ` (ask of ${hit.ferret})` : '';
    return `${hitReference(hit)} ${hit.kind} [${hit.standing}]${owner} ${hit.title}${match === '' ? '' : ` — ${match}`}`;
  });
  const more =
    answer.total > answer.hits.length
      ? [`(${String(answer.hits.length)} of ${String(answer.total)} shown; narrow it with kind or open)`]
      : [];
  const truncated =
    answer.truncated === true
      ? ['More matched than the search looked at: only the best matches of each store are listed. Narrow the query.']
      : [];
  return [...lines, ...more, ...truncated, ...partial, ...older].join('\n');
}

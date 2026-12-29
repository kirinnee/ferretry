import {
  type CostFigure,
  type CostRow,
  type CostWindows,
  costWords,
  figureKind,
  type LiveCost,
  nothingRead,
  partlyRead,
  sessionsMissing,
} from '../../contract/index.ts';
import { DASH, renderTable, usdMicros } from './format.ts';

const WINDOW_TITLES = ['1h', '24h', '7d'] as const;

/**
 * One figure, worded by the rule every reader shares (`costWords`): `~$0.1234` is an estimate; a trailing `*` is a floor (some
 * calls had no price, or — for a total, given `coverage` — some session is not counted yet); `unpriced (n)` is calls with no
 * price at all (no number, never $0); `not read yet` is a total when nothing has been read; `not counted yet` is a partly read
 * session (`partial`) or total that has reached no call yet, and a star marks what a partly read one counted so far.
 */
export const costCell = (figure: CostFigure, coverage?: LiveCost['coverage'], partial = false): string =>
  costWords(figure, coverage, usdMicros, false, partial);

/** One row of figures; `floor` names the windows that lost calls to the session's cell cap: each is a floor, marked like a partial read. */
const cells = (
  windows: CostWindows,
  coverage?: LiveCost['coverage'],
  partial = false,
  floor: readonly (typeof WINDOW_TITLES)[number][] = [],
): string[] => WINDOW_TITLES.map(key => costCell(windows[key], coverage, partial || floor.includes(key)));

const breakdown = (title: string, rows: readonly CostRow[], coverage: LiveCost['coverage']): string[] =>
  rows.length === 0
    ? []
    : [
        '',
        renderTable(
          [title, 'SESSIONS', ...WINDOW_TITLES],
          rows.map(row => [row.label, String(row.sessions), ...cells(row.windows, coverage, false, row.floor)]),
        ),
      ];

/**
 * The line `fy usage` adds for live sessions, and, when some session is only partly read, the sentence that says why (a `*`
 * or "not counted yet" with no reason is a puzzle).
 */
export const liveCostSummary = (cost: LiveCost): string =>
  [
    `Live sessions (API-equivalent estimate): ${WINDOW_TITLES.map(key => `${key} ${costCell(cost.windows[key], cost.coverage, cost.floor?.includes(key) === true)}`).join(' · ')} — \`fy usage spend\` for the breakdown`,
    ...((partlyRead(cost.coverage) || (cost.floor?.length ?? 0) > 0) && cost.coverage.why !== undefined
      ? [cost.coverage.why]
      : []),
  ].join('\n');

/** `fy usage spend`: what live sessions cost over the last hour, day and week; every number marked, every gap said. */
export function renderLiveCost(cost: LiveCost): string[] {
  const shown = [
    cost.windows,
    ...cost.leads.map(row => row.windows),
    ...cost.logins.map(row => row.windows),
    ...cost.models.map(row => row.windows),
    ...cost.sessions.filter(session => session.status === 'read' || session.status === 'partial').map(s => s.windows),
  ].flatMap(windows => WINDOW_TITLES.map(key => windows[key]));
  const kinds = new Set(shown.map(figureKind));
  const floor =
    kinds.has('floor') ||
    partlyRead(cost.coverage) ||
    (cost.floor?.length ?? 0) > 0 ||
    (!nothingRead(cost.coverage) && sessionsMissing(cost.coverage) > 0);
  const sessions = cost.sessions.map(session => {
    const figures = session.status === 'read' || session.status === 'partial';
    return [
      session.name,
      figures ? session.state : session.status,
      ...(figures
        ? cells(session.windows, undefined, session.status === 'partial', session.floor)
        : WINDOW_TITLES.map(() => DASH)),
      session.total === null ? DASH : costCell(session.total, undefined, session.status === 'partial'),
    ];
  });
  return [
    `Live session spend — ${cost.note}`,
    '',
    renderTable(
      ['ALL SESSIONS', ...WINDOW_TITLES],
      [['(all)', ...cells(cost.windows, cost.coverage, false, cost.floor)]],
    ),
    ...breakdown('LEAD (WITH HELPERS)', cost.leads, cost.coverage),
    ...breakdown('SIGN-IN', cost.logins, cost.coverage),
    ...breakdown('MODEL', cost.models, cost.coverage),
    ...(sessions.length === 0 ? [] : ['', renderTable(['SESSION', 'STATE', ...WINDOW_TITLES, 'RUN SO FAR'], sessions)]),
    ...cost.sessions
      .filter(session => session.note !== undefined)
      .map(session => `${session.name}: ${session.note ?? ''}`),
    ...(cost.coverage.omitted > 0
      ? [`${String(cost.coverage.omitted)} quieter sessions are not listed; every total above counts them.`]
      : []),
    ...(cost.coverage.why === undefined ? [] : [cost.coverage.why]),
    ...(floor
      ? [
          '* a floor: some calls had no price in the catalog, some sessions are not counted yet or only partly read, or a long session lost its oldest detail. None is ever counted as free.',
        ]
      : []),
    ...(kinds.has('unpriced')
      ? ['no list price (n): n calls ran and none had a price in the catalog, so there is no figure; it is not $0.']
      : []),
    ...(partlyRead(cost.coverage)
      ? ['not counted yet: a partly read session whose read has not reached a call; it is not $0.']
      : []),
  ];
}

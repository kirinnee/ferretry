import type { CostFigure, CostRow, CostWindows, LiveCost } from '../../contract/index.ts';
import { DASH, renderTable, usdMicros } from './format.ts';

const WINDOW_TITLES = ['1h', '24h', '7d'] as const;

/** `~$0.1234`: the `~` marks an estimate on every number; a trailing `*` says some calls had no price, so it is a floor. */
export const costCell = (figure: CostFigure): string =>
  `~${usdMicros(figure.usdMicros)}${figure.unpricedCalls > 0 ? '*' : ''}`;

const cells = (windows: CostWindows): string[] => WINDOW_TITLES.map(key => costCell(windows[key]));

const breakdown = (title: string, rows: readonly CostRow[]): string[] =>
  rows.length === 0
    ? []
    : [
        '',
        renderTable(
          [title, 'SESSIONS', ...WINDOW_TITLES],
          rows.map(row => [row.label, String(row.sessions), ...cells(row.windows)]),
        ),
      ];

/** The one line `fy usage` adds for live sessions. */
export const liveCostSummary = (cost: LiveCost): string =>
  `Live sessions (API-equivalent estimate): ${WINDOW_TITLES.map(key => `${key} ${costCell(cost.windows[key])}`).join(' · ')} — \`fy usage spend\` for the breakdown`;

/** `fy usage spend`: what live sessions cost over the last hour, day and week; every number marked, every gap said. */
export function renderLiveCost(cost: LiveCost): string[] {
  const anyUnpriced = [
    cost.windows,
    ...cost.leads.map(row => row.windows),
    ...cost.models.map(row => row.windows),
  ].some(windows => WINDOW_TITLES.some(key => windows[key].unpricedCalls > 0));
  const sessions = cost.sessions.map(session => {
    const figures = session.status === 'read' || session.status === 'partial';
    return [
      session.name,
      figures ? session.state : session.status,
      ...(figures ? cells(session.windows) : WINDOW_TITLES.map(() => DASH)),
      session.total === null
        ? DASH
        : costCell({ usdMicros: session.total.usdMicros, calls: 0, unpricedCalls: session.total.unpricedCalls }),
    ];
  });
  return [
    `Live session spend — ${cost.note}`,
    '',
    renderTable(['ALL SESSIONS', ...WINDOW_TITLES], [['(all)', ...cells(cost.windows)]]),
    ...breakdown('LEAD (WITH HELPERS)', cost.leads),
    ...breakdown('SIGN-IN', cost.logins),
    ...breakdown('MODEL', cost.models),
    ...(sessions.length === 0 ? [] : ['', renderTable(['SESSION', 'STATE', ...WINDOW_TITLES, 'RUN SO FAR'], sessions)]),
    ...cost.sessions
      .filter(session => session.note !== undefined)
      .map(session => `${session.name}: ${session.note ?? ''}`),
    ...(cost.coverage.omitted > 0
      ? [`${String(cost.coverage.omitted)} quieter sessions are not listed; every total above counts them.`]
      : []),
    ...(cost.coverage.why === undefined ? [] : [cost.coverage.why]),
    ...(anyUnpriced
      ? ['* some calls had no price in the catalog, so that figure is a floor; they are counted, never free.']
      : []),
  ];
}

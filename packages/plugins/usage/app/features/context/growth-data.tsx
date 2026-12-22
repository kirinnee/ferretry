import { useState } from 'react';
import type { ContextAnalysis } from '../../../contract/index.ts';

const PAGE_ROWS = 50;

/** The chart's exact bounded inputs, including markers that thinning left between request points. */
export function GrowthData({ analysis }: { readonly analysis: ContextAnalysis }) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(0);
  const { growth, compactions, members } = analysis;
  const points = growth.series.flatMap(series =>
    series.points.map(([at, tokens]) => ({
      at,
      tokens: tokens as number | null,
      ferret: series.ferret,
      marker: 'Request',
    })),
  );
  const rows = [
    ...points,
    ...growth.misses.map(miss => ({ at: miss.t, tokens: miss.tokens, ferret: miss.ferret, marker: 'Cache miss' })),
    ...compactions.map((item, index) => ({
      at: Date.parse(item.at),
      tokens: item.after,
      ferret: item.ferret,
      marker: `C${String(index + 1)} · ${item.trigger ?? 'compaction'} · ${item.before === null ? 'before not stated' : `${item.before.toLocaleString('en-US')} before`}`,
    })),
  ].sort((a, b) => a.at - b.at);
  const seen = new Map<string, number>();
  const keyed = rows.map(row => {
    const identity = JSON.stringify([row.ferret, row.at, row.tokens, row.marker]);
    const occurrence = seen.get(identity) ?? 0;
    seen.set(identity, occurrence + 1);
    return { ...row, key: `${identity}:${occurrence}` };
  });
  const start = Math.min(page * PAGE_ROWS, Math.max(0, Math.ceil(rows.length / PAGE_ROWS) - 1) * PAGE_ROWS);
  const firstAt = Math.min(...points.map(point => point.at));
  const nameOf = (id: string) => members.find(member => member.id === id)?.name ?? id;
  return (
    <details className="ctx-chart-data" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>
        Chart data · {points.length} points, {growth.misses.length + compactions.length} markers
      </summary>
      {open ? (
        <>
          <p className="ctx-cap">
            Elapsed time starts at the first plotted request. Window:{' '}
            {growth.window === null ? 'not stated' : `${growth.window.toLocaleString('en-US')} tokens`}. Values are
            exact; the same thinning and omissions as the chart apply.
          </p>
          <div>
            <table className="ctx-t">
              <caption className="ctx-cap">Plotted context values and markers</caption>
              <thead>
                <tr>
                  <th>Ferret</th>
                  <th className="r">Elapsed (s)</th>
                  <th className="r">Tokens</th>
                  <th>Point / marker</th>
                </tr>
              </thead>
              <tbody>
                {keyed.slice(start, start + PAGE_ROWS).map(row => (
                  <tr key={row.key}>
                    <th scope="row">{nameOf(row.ferret)}</th>
                    <td className="r">{((row.at - firstAt) / 1_000).toFixed(3)}</td>
                    <td className="r">{row.tokens === null ? 'not stated' : row.tokens.toLocaleString('en-US')}</td>
                    <td>{row.marker}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="ctx-chart-data-pages">
            <span className="ctx-cap">
              {start + 1}–{Math.min(start + PAGE_ROWS, rows.length)} of {rows.length} rows
            </span>
            <button
              className="ctx-btn"
              type="button"
              aria-label="Previous chart data page"
              disabled={start === 0}
              onClick={() => setPage(Math.max(0, start / PAGE_ROWS - 1))}
            >
              Previous
            </button>
            <button
              className="ctx-btn"
              type="button"
              aria-label="Next chart data page"
              disabled={start + PAGE_ROWS >= rows.length}
              onClick={() => setPage(start / PAGE_ROWS + 1)}
            >
              Next
            </button>
          </div>
        </>
      ) : null}
    </details>
  );
}

import { DonutChart, useDataView } from '@ferretry/app/ui';
import type { BreakdownRow } from './time-model.ts';

/**
 * WHERE IT WENT: one row per part with its swatch, name, bar, amount and share (the shares add up to 100), largest first.
 * Cool adds the ring beside the same figures. Tapping a row dims every other bar of the timeline (tap it again to stop);
 * the ring's own list is read the same way, so both looks do the same thing.
 */
export function WhereItWent({
  elsewhere = [],
  rows,
  total,
  spell,
  chosen,
  onChoose,
}: {
  readonly rows: readonly BreakdownRow[];
  readonly total: number;
  readonly spell: (value: number) => string;
  readonly chosen: string | null;
  readonly onChoose: (key: string | null) => void;
  /** Failures of kinds that have no row: they happened in the background, outside the totals. */
  readonly elsewhere?: readonly { readonly word: string; readonly failed: number }[];
}) {
  const cool = useDataView() === 'cool';
  const background =
    elsewhere.length === 0 ? null : (
      <p className="tm-failed" data-time-background-failed="">
        In the background, not in the totals: ✕{' '}
        {elsewhere.map(each => `${String(each.failed)} failed (${each.word})`).join(', ')}
      </p>
    );
  if (rows.length === 0) return <>{background ?? <p className="tm-cap">Nothing to split yet.</p>}</>;
  const toggle = (key: string): void => onChoose(chosen === key ? null : key);
  if (cool)
    return (
      <div
        className="tm-cool"
        data-time-where=""
        onClickCapture={event => {
          const key = (event.target as Element).closest('[data-donut-row]')?.getAttribute('data-donut-row');
          if (key !== null && key !== undefined) toggle(key);
        }}
      >
        <DonutChart
          centre={{ value: total, label: 'in all' }}
          format={spell}
          slices={rows.map(row => ({
            key: row.key,
            label: row.failed > 0 ? `${row.word} (✕ ${String(row.failed)} failed)` : row.word,
            value: row.value,
            share: `${String(row.share)}%`,
            text: spell(row.value),
            tone: row.tone,
          }))}
          title="Share of the total"
        />
        {background}
      </div>
    );
  const top = rows[0]?.value ?? 1;
  return (
    <>
      <ul className="tm-rows" data-time-where="">
        {rows.map(row => (
          <li key={row.key}>
            <button
              aria-pressed={chosen === row.key}
              className="tm-row"
              data-on={chosen === row.key ? '' : undefined}
              data-time-row={row.key}
              onClick={() => toggle(row.key)}
              type="button"
            >
              <span
                aria-hidden="true"
                className="tm-sw"
                data-striped={row.striped ? '' : undefined}
                style={{ ['--c' as string]: row.tone }}
              />
              <span className="tm-row-name">
                {row.word}
                {row.failed > 0 ? <small className="tm-failed">✕ {row.failed} failed</small> : null}
              </span>
              <span aria-hidden="true" className="tm-track">
                <span
                  className="tm-fill"
                  data-striped={row.striped ? '' : undefined}
                  style={{ width: `${String((row.value / top) * 100)}%`, ['--c' as string]: row.tone }}
                />
              </span>
              <span className="tm-n">{spell(row.value)}</span>
              <span className="tm-p">{String(row.share)}%</span>
            </button>
          </li>
        ))}
      </ul>
      {background}
    </>
  );
}

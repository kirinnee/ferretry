import { DonutChart, useDataView } from '@ferretry/app/ui';
import type { BreakdownRow } from './time-model.ts';

/** The ticks of a list of kinds: a kind is counted, or left out of the shares and the sentence over the page. */
export interface KindTicks {
  /** The kinds left out that have time, largest first: they sit at the end of the list, dimmed, with their time and no share. */
  readonly left: readonly BreakdownRow[];
  readonly onKind: (key: string, counted: boolean) => void;
}

const Swatch = ({ row }: { readonly row: BreakdownRow }) => (
  <span
    aria-hidden="true"
    className="tm-sw"
    data-hollow={row.hollow === true ? '' : undefined}
    data-striped={row.striped ? '' : undefined}
    style={{ ['--c' as string]: row.tone }}
  />
);

const Tick = ({
  counted,
  onKind,
  row,
}: {
  readonly counted: boolean;
  readonly onKind: KindTicks['onKind'];
  readonly row: BreakdownRow;
}) => (
  <label className="tm-tick">
    <input
      aria-label={`Count ${row.word}`}
      checked={counted}
      className="size-4"
      data-time-kind={row.key}
      onChange={event => onKind(row.key, event.target.checked)}
      type="checkbox"
    />
  </label>
);

/**
 * WHERE IT WENT: ONE list, one row per part with its swatch, name, bar, amount and share (the shares add up to 100), largest first.
 * With ticks, the tick is in the row: a ticked row is counted; a kind left out sits at the end, dimmed, with its time and no share.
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
  ticks,
}: {
  readonly rows: readonly BreakdownRow[];
  readonly total: number;
  readonly spell: (value: number) => string;
  readonly chosen: string | null;
  readonly onChoose: (key: string | null) => void;
  /** Failures of kinds that have no row: they happened in the background, outside the totals. */
  readonly elsewhere?: readonly { readonly word: string; readonly failed: number }[];
  /** Absent for a list that has no kinds to tick (the cost parts). */
  readonly ticks?: KindTicks;
}) {
  const cool = useDataView() === 'cool';
  const left = ticks?.left ?? [];
  const background =
    elsewhere.length === 0 ? null : (
      <p className="tm-failed" data-time-background-failed="">
        In the background, not in the totals: ✕{' '}
        {elsewhere.map(each => `${String(each.failed)} failed (${each.word})`).join(', ')}
      </p>
    );
  if (rows.length === 0 && left.length === 0)
    return <>{background ?? <p className="tm-cap">Nothing to split yet.</p>}</>;
  const toggle = (key: string): void => onChoose(chosen === key ? null : key);
  // A kind left out is a row too, at the end, so a tick can put it back.
  const leftRows = left.map(row => (
    <li className={ticks === undefined ? undefined : 'tm-withtick'} data-left-out={row.key} key={row.key}>
      {ticks === undefined ? null : <Tick counted={false} onKind={ticks.onKind} row={row} />}
      <div className="tm-row tm-row-out">
        <Swatch row={row} />
        <span className="tm-row-name">{row.word}</span>
        <span className="tm-n">{spell(row.value)}</span>
        <span aria-hidden="true" className="tm-p" />
      </div>
    </li>
  ));
  if (cool && rows.length > 0)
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
        {leftRows.length === 0 ? null : (
          <ul className="tm-rows" data-time-left-out="">
            {leftRows}
          </ul>
        )}
        {background}
      </div>
    );
  const top = rows[0]?.value ?? 1;
  return (
    <>
      <ul className="tm-rows" data-time-where="">
        {rows.map(row => (
          <li className={ticks === undefined ? undefined : 'tm-withtick'} key={row.key}>
            {ticks === undefined ? null : <Tick counted onKind={ticks.onKind} row={row} />}
            <button
              aria-pressed={chosen === row.key}
              className="tm-row"
              data-on={chosen === row.key ? '' : undefined}
              data-time-row={row.key}
              onClick={() => toggle(row.key)}
              type="button"
            >
              <Swatch row={row} />
              <span className="tm-row-name">
                {row.word}
                {row.failed > 0 ? <small className="tm-failed">✕ {row.failed} failed</small> : null}
              </span>
              <span aria-hidden="true" className="tm-track">
                <span
                  className="tm-fill"
                  data-hollow={row.hollow === true ? '' : undefined}
                  data-striped={row.striped ? '' : undefined}
                  style={{ width: `${String((row.value / top) * 100)}%`, ['--c' as string]: row.tone }}
                />
              </span>
              <span className="tm-n">{spell(row.value)}</span>
              <span className="tm-p">{String(row.share)}%</span>
            </button>
          </li>
        ))}
        {leftRows}
      </ul>
      {background}
    </>
  );
}

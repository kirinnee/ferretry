import { DonutChart, useDataView } from '@ferretry/app/ui';
import { useEffect, useRef } from 'react';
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
    data-dashed={row.dashed === true ? '' : undefined}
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
 * Cool adds the ring beside the same figures, and the same ticks under it. Tapping a row dims every other bar of the timeline (tap
 * it again to stop); the ring's own list is read the same way, so both looks do the same thing.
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
  // A ticked row moves between the counted rows and the end of the list, which re-makes its box: the tick that was pressed gets the
  // keyboard focus back, so a person ticking down the list does not start again from the top.
  const root = useRef<HTMLDivElement>(null);
  const refocus = useRef<string | null>(null);
  useEffect(() => {
    const key = refocus.current;
    refocus.current = null;
    if (key !== null) root.current?.querySelector<HTMLInputElement>(`[data-time-kind="${key}"]`)?.focus();
  });
  const onKind: KindTicks['onKind'] = (key, counted) => {
    refocus.current = key;
    ticks?.onKind(key, counted);
  };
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
  const tickClass = ticks === undefined ? undefined : 'tm-withtick';
  // A kind left out is a row too, at the end, so a tick can put it back.
  const leftItem = (row: BreakdownRow) => (
    <li className={tickClass} data-left-out={row.key} key={row.key}>
      {ticks === undefined ? null : <Tick counted={false} onKind={onKind} row={row} />}
      <div className="tm-row tm-row-out">
        <Swatch row={row} />
        <span className="tm-row-name">{row.word}</span>
        <span aria-hidden="true" className="tm-track" style={{ visibility: 'hidden' }} />
        <span className="tm-n">{spell(row.value)}</span>
        <span aria-hidden="true" className="tm-p" />
      </div>
    </li>
  );
  if (cool && rows.length > 0)
    return (
      <div
        className="tm-cool"
        data-time-where=""
        onClickCapture={event => {
          const key = (event.target as Element).closest('[data-donut-row]')?.getAttribute('data-donut-row');
          if (key !== null && key !== undefined) toggle(key);
        }}
        ref={root}
      >
        <DonutChart
          // The ring's total is what is counted: with a kind left out it does not say "in all".
          centre={{ value: total, label: left.length > 0 ? 'counted' : 'in all' }}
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
        {ticks === undefined ? null : (
          // The ring cannot tick a kind, so under it the same kinds are listed with their ticks: counted, then left out.
          <ul className="tm-rows" data-time-ticks="">
            {rows.map(row => (
              <li className={tickClass} key={row.key}>
                <Tick counted onKind={onKind} row={row} />
                <div className="tm-row">
                  <Swatch row={row} />
                  <span className="tm-row-name">{row.word}</span>
                  <span aria-hidden="true" className="tm-track" style={{ visibility: 'hidden' }} />
                  <span className="tm-n">{spell(row.value)}</span>
                  <span className="tm-p">{String(row.share)}%</span>
                </div>
              </li>
            ))}
            {left.map(leftItem)}
          </ul>
        )}
        {background}
      </div>
    );
  const top = rows[0]?.value ?? 1;
  return (
    <div ref={root}>
      <ul className="tm-rows" data-time-where="">
        {[
          ...rows.map(row => (
            <li className={tickClass} key={row.key}>
              {ticks === undefined ? null : <Tick counted onKind={onKind} row={row} />}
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
                    data-dashed={row.dashed === true ? '' : undefined}
                    data-hollow={row.hollow === true ? '' : undefined}
                    data-striped={row.striped ? '' : undefined}
                    style={{ width: `${String((row.value / top) * 100)}%`, ['--c' as string]: row.tone }}
                  />
                </span>
                <span className="tm-n">{spell(row.value)}</span>
                <span className="tm-p">{String(row.share)}%</span>
              </button>
            </li>
          )),
          ...left.map(leftItem),
        ]}
      </ul>
      {background}
    </div>
  );
}

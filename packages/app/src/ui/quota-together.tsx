/**
 * WHAT IS LEFT, ALL LOGINS TOGETHER, drawn one way on the first page's card and at the top of Insights. It reads nothing: the owner of
 * the facts (Logins' `quotaTogether`) hands over the numbers and the words, already said. The shapes below are structural, so that
 * answer is passed as it is and this part imports no plugin.
 *
 *   - One line per KIND of login: its name and what it stands on at the left, its number big at the right ("Claude … 53% left").
 *     Kinds are never mixed.
 *   - Under it the refreshes, one line each in three columns: when | which logins | what it gives back ("+35%"). The first row is the
 *     next refresh and stands out; "Gives back" is said once, above the column. A reader that cannot see the columns hears each row whole.
 *   - A login that does not count is named with its reason, never drawn as 0.
 *   - The tone follows the number as the bars do (25% and under warns, 10% and under is loud), and the number is always said.
 */
import { useState } from 'react';
import { usageTone, wholeLeft } from './login-usage.tsx';
import './quota-together.css';

export interface TogetherRefreshView {
  readonly at: number;
  /** "Sun 2:18 AM": the weekday short, and the date past six days. */
  readonly whenShort: string;
  /** Labels of the logins, for the middle column. */
  readonly names: readonly string[];
  readonly points: number;
  /** The whole row for a screen reader: "Sunday 2:18 AM · Claude · ember · gives back 35%". */
  readonly words: string;
}

export interface TogetherLeftOutView {
  readonly id: string;
  readonly name: string;
  /** "signed out", "switched off", "week not measured", "refilled Sunday 10:00 AM, not read since". */
  readonly words: string;
}

export interface TogetherKindView {
  readonly id: string;
  readonly label: string;
  /** Whole percent left; absent when no login of the kind counts. */
  readonly percent?: number;
  readonly counted: number;
  readonly of: number;
  readonly weighed?: boolean;
  readonly leftOut: readonly TogetherLeftOutView[];
  /** Why no login of the kind counts: only not known yet (one calm line), or something else too. Absent where the kind has a number. */
  readonly nothing?: 'not-known' | 'other';
  /** The first refresh that gives points back. */
  readonly next?: TogetherRefreshView;
  /** Every coming refresh in order of time. */
  readonly refreshes: readonly TogetherRefreshView[];
}

export interface QuotaTogetherProps {
  readonly kinds: readonly TogetherKindView[];
  /** The one short line at the end: "Every login counts the same. Plan sizes are not known." Empty: no line. */
  readonly note: string;
  /** Only each kind's next refresh, then one button for the whole block ("Show all 8 refreshes"); absent shows every refresh (Insights). */
  readonly onlyNext?: boolean;
  /** A computer's name, said above its block where more than one computer is drawn. */
  readonly computer?: string;
}

/** "4 of 6 logins counted" where something is left out, else how many. */
export const standsOn = (counted: number, of: number): string =>
  counted < of ? `${String(counted)} of ${String(of)} logins counted` : of === 1 ? '1 login' : `${String(of)} logins`;

/** The one line under a kind none of whose logins is measured yet. */
const NOT_KNOWN_LINE = 'Not known yet. Check now in Logins reads it.';

/** The refreshes to draw, the next one first. */
const rowsOf = (kind: TogetherKindView, onlyNext: boolean): readonly TogetherRefreshView[] => {
  const next = kind.next;
  if (next === undefined) return onlyNext ? [] : kind.refreshes;
  if (onlyNext) return [next];
  return [next, ...kind.refreshes.filter(r => r.at !== next.at || r.words !== next.words)];
};

function Refreshes({ rows, label }: { readonly rows: readonly TogetherRefreshView[]; readonly label: string }) {
  if (rows.length === 0) return null;
  return (
    <>
      <div aria-hidden="true" className="fy-together__colhead">
        <span>Next weekly refresh</span>
        <span>Gives back</span>
      </div>
      <ol aria-label={`${label}: coming refreshes`} className="fy-together__rows">
        {rows.map((row, at) => (
          <li
            aria-label={row.words}
            className="fy-together__row"
            data-next={at === 0 ? '' : undefined}
            key={`${String(row.at)}-${row.words}`}
          >
            <span aria-hidden="true" className="fy-together__when">
              {row.whenShort}
            </span>
            <span aria-hidden="true" className="fy-together__who" title={row.names.join(' + ')}>
              {row.names.join(' + ')}
            </span>
            <span aria-hidden="true" className="fy-together__pts">{`+${String(row.points)}%`}</span>
          </li>
        ))}
      </ol>
    </>
  );
}

function Kind({ kind, onlyNext }: { readonly kind: TogetherKindView; readonly onlyNext: boolean }) {
  const percent = kind.percent === undefined ? undefined : wholeLeft(kind.percent);
  return (
    <section
      aria-label={
        percent === undefined
          ? kind.nothing === 'not-known'
            ? `${kind.label}: not known yet`
            : `${kind.label}: no login counts`
          : `${kind.label} ${String(percent)}% left`
      }
      className="fy-together__kind"
    >
      <div className="fy-together__top">
        <div className="fy-together__id">
          <span className="fy-together__label" title={kind.label}>
            {kind.label}
          </span>
          {kind.counted === 0 ? null : <span className="fy-together__stands">{standsOn(kind.counted, kind.of)}</span>}
        </div>
        {percent === undefined || kind.percent === undefined ? null : (
          <div className="fy-together__big" data-tone={usageTone(kind.percent)}>
            <span className="fy-together__num">{percent}%</span>
            <span className="fy-together__left">left</span>
          </div>
        )}
      </div>
      {percent === undefined ? (
        <p className="fy-together__none">
          {kind.nothing === 'not-known' ? NOT_KNOWN_LINE : 'No login of this kind counts right now.'}
        </p>
      ) : null}
      <Refreshes label={kind.label} rows={rowsOf(kind, onlyNext)} />
      {kind.leftOut.length === 0 || (kind.nothing === 'not-known' && kind.of < 2) ? null : (
        <ul aria-label={`${kind.label}: not counted`} className="fy-together__out">
          {kind.leftOut.map(out => (
            <li key={out.id}>
              <span className="fy-together__out-name" title={out.name}>
                {out.name}
              </span>
              <span className="fy-together__out-why">{out.words}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The small heading between the kinds' block and the login rows under it. */
export function TogetherRowsHeading() {
  return <h3 className="fy-together__rows-head">Each login</h3>;
}

/** The kinds' numbers and refreshes, one block each, and the line under them. Draws nothing when there is no kind. */
export function QuotaTogether({ kinds, note, onlyNext = false, computer }: QuotaTogetherProps) {
  const [all, setAll] = useState(false);
  if (kinds.length === 0) return null;
  const collapsed = onlyNext && !all;
  const total = kinds.reduce((sum, kind) => sum + kind.refreshes.length, 0);
  const shown = kinds.reduce((sum, kind) => sum + rowsOf(kind, true).length, 0);
  return (
    <div className="fy-together">
      {computer === undefined ? null : (
        <div className="fy-together__computer" title={computer}>
          {computer}
        </div>
      )}
      <div className="fy-together__kinds">
        {kinds.map(kind => (
          <Kind key={kind.id} kind={kind} onlyNext={collapsed} />
        ))}
      </div>
      {collapsed && total > shown ? (
        <button className="fy-together__more" onClick={() => setAll(true)} type="button">
          {`Show all ${String(total)} refreshes`}
        </button>
      ) : null}
      {note === '' ? null : <p className="fy-together__note">{note}</p>}
    </div>
  );
}

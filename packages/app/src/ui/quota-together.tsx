/**
 * WHAT IS LEFT, ALL LOGINS TOGETHER, drawn one way on the first page's card and at the top of Insights. It reads nothing: the owner of
 * the facts (Logins' `quotaTogether`) hands over the numbers and the words, already said. The shapes below are structural, so that
 * answer is passed as it is and this part imports no plugin.
 *
 *   - One big number per KIND of login ("Claude 48% left"); kinds are never mixed.
 *   - The next refresh right under it ("Sunday 10:00 AM · Claude · work · gives back 17%"), then the ones after it in time order.
 *   - A login that does not count is named with its reason, never drawn as 0.
 *   - The tone follows the number as the bars do (25% and under warns, 10% and under is loud), and the number is always said.
 */
import { useState } from 'react';
import { usageTone, wholeLeft } from './login-usage.tsx';
import './quota-together.css';

export interface TogetherRefreshView {
  readonly at: number;
  /** "Sunday 10:00 AM · Claude · work · gives back 17%". */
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
  /** The first refresh that gives points back. */
  readonly next?: TogetherRefreshView;
  /** Every coming refresh in order of time. */
  readonly refreshes: readonly TogetherRefreshView[];
}

export interface QuotaTogetherProps {
  readonly kinds: readonly TogetherKindView[];
  /** The one short line at the end: "Every login counts the same. Plan sizes are not known." */
  readonly note: string;
  /** How many coming refreshes show before "Show all N"; absent shows all (Insights). */
  readonly comingLimit?: number;
  /** A computer's name, said above its block where more than one computer is drawn. */
  readonly computer?: string;
}

/** A refresh's words with "gives back 17%" kept together, so the line breaks between the names, never inside the points. */
function RefreshWords({ words }: { readonly words: string }) {
  const split = /^(.*) · (gives back \d+%)$/u.exec(words);
  if (split === null) return <>{words}</>;
  return (
    <>
      {split[1]} · <span className="fy-together__points">{split[2]}</span>
    </>
  );
}

/** "4 of 6 logins" where something is left out, else nothing (one login says "1 login"). */
export const standsOn = (counted: number, of: number): string =>
  counted < of ? `${String(counted)} of ${String(of)} logins` : of === 1 ? '1 login' : `${String(of)} logins`;

function Kind({ kind, comingLimit }: { readonly kind: TogetherKindView; readonly comingLimit?: number }) {
  const [all, setAll] = useState(false);
  // The next refresh is said once, above; the list holds the ones after it (and any that give nothing).
  const next = kind.next;
  const rest =
    next === undefined ? kind.refreshes : kind.refreshes.filter(r => r.at !== next.at || r.words !== next.words);
  const limited = comingLimit !== undefined && !all && rest.length > comingLimit;
  const shown = limited ? rest.slice(0, comingLimit) : rest;
  const percent = kind.percent === undefined ? undefined : wholeLeft(kind.percent);
  return (
    <section
      aria-label={percent === undefined ? `${kind.label}: no login counts` : `${kind.label} ${String(percent)}% left`}
      className="fy-together__kind"
    >
      <div className="fy-together__label" title={kind.label}>
        {kind.label}
      </div>
      {percent === undefined || kind.percent === undefined ? (
        <p className="fy-together__none">No login of this kind counts right now.</p>
      ) : (
        <div className="fy-together__big" data-tone={usageTone(kind.percent)}>
          <span className="fy-together__num">{percent}%</span>
          <span className="fy-together__left">left</span>
          <span className="fy-together__stands">{standsOn(kind.counted, kind.of)}</span>
        </div>
      )}
      {kind.next === undefined ? null : (
        <p className="fy-together__next">
          <span className="fy-together__next-tag">Next</span> <RefreshWords words={kind.next.words} />
        </p>
      )}
      {rest.length === 0 ? null : (
        <ol aria-label={`${kind.label}: coming refreshes`} className="fy-together__coming">
          {shown.map(refresh => (
            <li key={`${String(refresh.at)}-${refresh.words}`}>
              <RefreshWords words={refresh.words} />
            </li>
          ))}
        </ol>
      )}
      {limited ? (
        <button className="fy-together__more" onClick={() => setAll(true)} type="button">
          {`Show all ${String(kind.refreshes.length)}`}
        </button>
      ) : null}
      {kind.leftOut.length === 0 ? null : (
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

/** The kinds' numbers and refreshes, one block each, and the line under them. Draws nothing when there is no kind. */
export function QuotaTogether({ kinds, note, comingLimit, computer }: QuotaTogetherProps) {
  if (kinds.length === 0) return null;
  return (
    <div className="fy-together">
      {computer === undefined ? null : (
        <div className="fy-together__computer" title={computer}>
          {computer}
        </div>
      )}
      <div className="fy-together__kinds">
        {kinds.map(kind => (
          <Kind key={kind.id} kind={kind} {...(comingLimit === undefined ? {} : { comingLimit })} />
        ))}
      </div>
      <p className="fy-together__note">{note}</p>
    </div>
  );
}

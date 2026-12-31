/**
 * ONE LOGIN AND WHAT IS LEFT ON IT, drawn one way everywhere (the first page of a computer, Settings › Runtimes, the picker of New
 * ferret). It reads nothing: the owner of the facts hands them over, already in words where they are words.
 *
 *   - A bar is what is LEFT: a full bar is plenty. The tone follows the number (25% and under warns, 10% and under is loud), and
 *     the number is always said too, so nothing hangs on colour.
 *   - Unknown is not zero. A window nobody measured is left out; a login with nothing measured says `note` ("no usage data").
 */
import type { ReactNode } from 'react';
import './login-usage.css';

/** One window of a login: how much is left, in percent, and when it refills ("refills in 1 h 40 min", "refills Sat"; never "full in", which reads as "used up in"). */
export interface UsageWindow {
  readonly left: number;
  readonly resets?: string;
}

export type UsageTone = 'ok' | 'warn' | 'err';

/** Whole percent left, held inside 0 to 100. */
export const wholeLeft = (left: number): number => Math.max(0, Math.min(100, Math.round(left)));
export const usageTone = (left: number): UsageTone => {
  const whole = wholeLeft(left);
  return whole <= 10 ? 'err' : whole <= 25 ? 'warn' : 'ok';
};

/**
 * The track of one bar: what is LEFT, filled. No `left` means nothing is known: the track is empty with a dashed edge, never 0 and never 100.
 * `label` makes it a picture with a name (a bar that stands alone); without it the words beside it say the same.
 */
export function UsageTrack({ left, label }: { readonly left?: number; readonly label?: string }) {
  return (
    <div
      className="fy-usage-bar__track"
      data-unknown={left === undefined ? '' : undefined}
      {...(label === undefined ? {} : { 'aria-label': label, role: 'img' })}
    >
      {left === undefined ? null : (
        <span className="fy-usage-bar__fill" style={{ width: `${String(wholeLeft(left))}%` }} />
      )}
    </div>
  );
}

/** One bar of what is left, with its words under it. `name` is the window as it is said ("5 h", "Week"). */
export function UsageBar({ name, left, resets }: UsageWindow & { readonly name: string }) {
  const whole = wholeLeft(left);
  return (
    <div className="fy-usage-bar" data-tone={usageTone(left)}>
      <UsageTrack label={`${name}: ${String(whole)}% left`} left={left} />
      <div className="fy-usage-bar__words">
        <span>
          {name} <b>{whole}% left</b>
        </span>
        {resets === undefined ? null : <span>{resets}</span>}
      </div>
    </div>
  );
}

/** The window that runs out first; between equals the week, which is away longer. */
export const tighterWindow = (fiveHour?: UsageWindow, week?: UsageWindow): UsageWindow | undefined =>
  fiveHour === undefined || (week !== undefined && week.left <= fiveHour.left) ? week : fiveHour;

export interface LoginUsageProps {
  /** The login as the owner says it: "Claude · work". Cut with an ellipsis when it does not fit; whole in the tooltip. */
  readonly name: string;
  /** The model in words, or whatever belongs under the name. */
  readonly detail?: ReactNode;
  /** The login's state where it is not simply fine: a badge, "signed out", "paused by your limit". Drawn at the end of the name's line. */
  readonly state?: ReactNode;
  readonly fiveHour?: UsageWindow;
  readonly week?: UsageWindow;
  /** A row in a list: ONE number, the window that runs out first. Both windows belong on the login's own page. */
  readonly tightest?: boolean;
  /** Money where a login counts in money: "$12.40 left". */
  readonly money?: string;
  /** Said when nothing was measured: "no usage data". */
  readonly note?: string;
  /** The name whole, on a second line where it must (Insights), instead of cut with an ellipsis. */
  readonly wholeName?: boolean;
}

/** The login's name line, and its bars or its money. A block with no box of its own: the list or card around it owns the edges. */
export function LoginUsage({ name, detail, state, fiveHour, week, tightest, money, note, wholeName }: LoginUsageProps) {
  // One thing per row: a login that is held says why, and what is left on it waits for its own page.
  const one = tightest === true && state === undefined ? tighterWindow(fiveHour, week) : undefined;
  return (
    <div className="fy-login-usage">
      <div className="fy-login-usage__head">
        <span
          className={wholeName === true ? 'fy-login-usage__name fy-login-usage__name--whole' : 'fy-login-usage__name'}
          title={name}
        >
          {name}
        </span>
        {one?.resets === undefined ? null : <span className="fy-login-usage__aside">{one.resets}</span>}
        {tightest === true ? state : null}
        {one === undefined ? null : (
          <span className="fy-login-usage__money" data-tone={usageTone(one.left)}>
            {wholeLeft(one.left)}% left
          </span>
        )}
        {money === undefined || one !== undefined ? null : <span className="fy-login-usage__money">{money}</span>}
        {tightest === true ? null : state}
      </div>
      {detail === undefined ? null : <div className="fy-login-usage__detail">{detail}</div>}
      {one === undefined ? null : (
        <div aria-hidden="true" className="fy-login-usage__one fy-usage-bar" data-tone={usageTone(one.left)}>
          <UsageTrack left={one.left} />
        </div>
      )}
      {tightest === true || (fiveHour === undefined && week === undefined) ? null : (
        <div className="fy-login-usage__bars">
          {fiveHour === undefined ? null : <UsageBar name="5 h" {...fiveHour} />}
          {week === undefined ? null : <UsageBar name="Week" {...week} />}
        </div>
      )}
      {note === undefined ? null : <div className="fy-login-usage__detail">{note}</div>}
    </div>
  );
}

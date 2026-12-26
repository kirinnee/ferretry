/**
 * WHAT IS LEFT, ALL LOGINS TOGETHER, drawn one way on the first page's card and at the top of Insights. It reads nothing: the owner of
 * the facts (Logins' `quotaTogether`) hands over the numbers and the words, already said. The shapes below are structural, so that
 * answer is passed as it is and this part imports no plugin.
 *
 *   - One line per KIND of login: its name and what it stands on at the left, its number big at the right ("Claude … 53% left").
 *     Kinds are never mixed.
 *   - Under it the refreshes, one line each in three columns: when | which logins | the room it gives back ("Room back: +35%"). The first row is the
 *     next refresh and stands out; Each row says "Room back" itself, with its day beside it. A reader that cannot see the columns hears each row whole.
 *   - A login that does not count is named with its reason, never drawn as 0.
 *   - The tone follows the number as the bars do (25% and under warns, 10% and under is loud), and the number is always said.
 */
import { type ReactNode, useState } from 'react';
import { usageTone, wholeLeft } from './login-usage.tsx';
import { RouteLink } from './route-link.tsx';
import './quota-together.css';

export interface TogetherRefreshView {
  readonly at: number;
  /** "Sun 2:18 AM": the weekday short, and the date past six days. */
  readonly whenShort: string;
  /** Labels of the logins, for the middle column. */
  readonly names: readonly string[];
  readonly points: number;
  /** The whole row for a screen reader: "Sunday 2:18 AM · Claude · ember · room back 35%". */
  readonly words: string;
}

export interface TogetherLeftOutView {
  readonly id: string;
  readonly name: string;
  /** "signed out", "switched off", "not known yet", "refilled Sunday 10:00 AM, not read since". */
  readonly words: string;
  /** Why it is left out ("signed-out", "switched-off", …): a signed-out login is said a little stronger. */
  readonly reason?: string;
  /** Only for a signed-out login: "key" has nothing to sign in to, so its link says "Add key". */
  readonly needs?: 'sign-in' | 'key';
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
  /** The logins a press of "Check now" reads (see `TogetherCheck`); none: no button. */
  readonly checkIds?: readonly string[];
  /** Who is missing from the count, in words: "1 signed out". */
  readonly missing?: string;
  /** The first refresh that gives points back. */
  readonly next?: TogetherRefreshView;
  /** Every coming refresh in order of time. */
  readonly refreshes: readonly TogetherRefreshView[];
}

/**
 * The button "Check now" under a kind that has no number. The caller owns what a press does (it reads the logins, one after another, and
 * the list once more) and says when one is running; this part only draws the button and what came of the last press. Nothing here
 * presses by itself.
 */
export interface TogetherCheck {
  /** The kind being checked now: its button is off and says "Checking…". Another kind's button stands (nothing runs twice at once). */
  readonly running?: string;
  /** What came of a press, by kind id: why there is no number, with a link where there is one to follow. */
  readonly said?: Readonly<Record<string, ReactNode>>;
  readonly onCheck: (kindId: string) => void;
}

export interface QuotaTogetherProps {
  readonly kinds: readonly TogetherKindView[];
  /** The one short line at the end: "Every login counts the same. Plan sizes are not known." Empty: no line. */
  readonly note: string;
  /** Only each kind's next refresh, then one button for the whole block ("Show all 8 refreshes"); absent shows every refresh (Insights). */
  readonly onlyNext?: boolean;
  /** A computer's name, said above its block where more than one computer is drawn. */
  readonly computer?: string;
  /** Offer "Check now" under a kind with nothing to show; absent: the kind sends a person to Logins in words. */
  readonly check?: TogetherCheck;
  /** The address of ONE login's page where it is signed in (Insights): a signed-out line then carries "Sign in" ("Add key" for a key). Absent: no link (the first page has its own button). */
  readonly signInTo?: (loginId: string) => string | undefined;
}

/** "4 of 6 logins counted, 1 signed out" where something is left out (who, when it is said), else how many. */
export const standsOn = (counted: number, of: number, missing = ''): string =>
  counted < of
    ? `${String(counted)} of ${String(of)} logins counted${missing === '' ? '' : `, ${missing}`}`
    : of === 1
      ? '1 login'
      : `${String(of)} logins`;

/** The line under a kind none of whose logins is measured yet, where a check could bring a number but no button is offered. */
const NOT_KNOWN_LINE = 'Not known yet. Check now in Logins reads it.';
/** Where the button stands under it, or where no login of the kind can be checked (a key): nothing is promised. */
const NOT_KNOWN_ALONE = 'Not known yet.';

/** Signed-out lines drawn on their own, one each; the rest are said once ("and 3 more signed out"). */
const SIGNED_OUT_LINES = 2;

/** The logins of a kind that are signed out (or need a key), each on a line of its own: name first, then what it is. */
function SignedOut({
  kind,
  signInTo,
}: {
  readonly kind: TogetherKindView;
  readonly signInTo?: (loginId: string) => string | undefined;
}) {
  const out = kind.leftOut.filter(each => each.reason === 'signed-out');
  if (out.length === 0) return null;
  const more = out.length - SIGNED_OUT_LINES;
  return (
    <ul aria-label={`${kind.label}: signed out`} className="fy-together__signed">
      {out.slice(0, SIGNED_OUT_LINES).map(each => {
        const to = signInTo?.(each.id);
        return (
          <li data-reason="signed-out" key={each.id}>
            <span className="fy-together__signed-words">
              <span className="fy-together__signed-name" title={each.name}>
                {each.name}
              </span>
              {`: ${each.words}`}
            </span>
            {to === undefined ? null : (
              <RouteLink className="fy-together__signin" to={to}>
                {each.needs === 'key' ? 'Add key' : 'Sign in'}
              </RouteLink>
            )}
          </li>
        );
      })}
      {more > 0 ? <li data-reason="signed-out-more">{`and ${String(more)} more signed out`}</li> : null}
    </ul>
  );
}

/** The refreshes to draw, the next one first. */
const rowsOf = (kind: TogetherKindView, onlyNext: boolean): readonly TogetherRefreshView[] => {
  const next = kind.next;
  if (next === undefined) return onlyNext ? [] : kind.refreshes;
  if (onlyNext) return [next];
  return [next, ...kind.refreshes.filter(r => r.at !== next.at || r.words !== next.words)];
};

/** Two logins in one row stand together because they refill at the same minute: said once, in the row's hover and to a reader. */
const whoTitle = (names: readonly string[]): string =>
  names.length > 1 ? `${names.join(' and ')} refill at the same minute` : names.join('');

function Refreshes({ rows, label }: { readonly rows: readonly TogetherRefreshView[]; readonly label: string }) {
  if (rows.length === 0) return null;
  return (
    <>
      <div aria-hidden="true" className="fy-together__colhead">
        <span>Next weekly refresh</span>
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
            <span aria-hidden="true" className="fy-together__who" title={whoTitle(row.names)}>
              {row.names.join(' and ')}
            </span>
            <span aria-hidden="true" className="fy-together__pts">{`Room back: +${String(row.points)}%`}</span>
          </li>
        ))}
      </ol>
    </>
  );
}

function Kind({
  kind,
  onlyNext,
  check,
  signInTo,
}: {
  readonly kind: TogetherKindView;
  readonly onlyNext: boolean;
  readonly check?: TogetherCheck;
  readonly signInTo?: (loginId: string) => string | undefined;
}) {
  const checkable = check !== undefined && (kind.checkIds?.length ?? 0) > 0;
  const running = check?.running === kind.id;
  const said = check?.said?.[kind.id];
  const percent = kind.percent === undefined ? undefined : wholeLeft(kind.percent);
  // Signed-out logins have their own lines. The rest are listed, except the one login the "Not known yet" line already is.
  const lone = kind.nothing === 'not-known' && kind.leftOut.filter(out => out.reason === 'not-measured').length === 1;
  const others = kind.leftOut.filter(out => out.reason !== 'signed-out' && !(lone && out.reason === 'not-measured'));
  return (
    <section
      aria-label={
        percent === undefined
          ? kind.nothing === 'not-known'
            ? `${kind.label}: not known yet`
            : kind.label
          : `${kind.label} ${String(percent)}% left`
      }
      className="fy-together__kind"
    >
      <div className="fy-together__top">
        <div className="fy-together__id">
          <span className="fy-together__label" title={kind.label}>
            {kind.label}
          </span>
          {kind.counted === 0 ? null : (
            <span className="fy-together__stands">{standsOn(kind.counted, kind.of, kind.missing ?? '')}</span>
          )}
        </div>
        {percent === undefined || kind.percent === undefined ? null : (
          <div className="fy-together__big" data-tone={usageTone(kind.percent)}>
            <span className="fy-together__num">{percent}%</span>
            <span className="fy-together__left">left this week</span>
          </div>
        )}
      </div>
      {percent === undefined && kind.nothing === 'not-known' ? (
        // The button stands at the RIGHT of the line that says nothing is known, to keep the height small; where the two do not fit
        // side by side (a narrow phone) it drops under the words, never over them.
        <div className="fy-together__nothingrow">
          <p className="fy-together__none">
            {checkable || (kind.checkIds?.length ?? 0) === 0 ? NOT_KNOWN_ALONE : NOT_KNOWN_LINE}
          </p>
          {checkable ? (
            <button
              aria-busy={running ? 'true' : undefined}
              className="fy-together__check"
              data-check-kind={kind.id}
              disabled={check?.running !== undefined}
              onClick={() => check?.onCheck(kind.id)}
              type="button"
            >
              {running ? 'Checking…' : 'Check now'}
            </button>
          ) : null}
        </div>
      ) : null}
      {percent === undefined && kind.nothing === 'not-known' && checkable && said !== undefined && !running ? (
        <p className="fy-together__said" data-check-said={kind.id} role="status">
          {said}
        </p>
      ) : null}
      <Refreshes label={kind.label} rows={rowsOf(kind, onlyNext)} />
      <SignedOut kind={kind} {...(signInTo === undefined ? {} : { signInTo })} />
      {others.length === 0 ? null : (
        <ul aria-label={`${kind.label}: not counted`} className="fy-together__out">
          {others.map(out => (
            <li data-reason={out.reason} key={out.id}>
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

/**
 * What came of a press of "Check now" with no number: the sentence, with the link to Logins INSIDE it where the sentence names it
 * ("…sign in again in Logins."), else at its end. No address (a view with no route): the sentence alone.
 */
export function TogetherSaid({
  words,
  link,
  to,
  linkClassName,
}: {
  readonly words: string;
  readonly link: string;
  readonly to?: string;
  readonly linkClassName?: string;
}) {
  if (to === undefined) return <>{words}</>;
  const at = words.indexOf(link);
  if (at === -1)
    return (
      <>
        {words}{' '}
        <RouteLink {...(linkClassName === undefined ? {} : { className: linkClassName })} to={to}>
          {link}
        </RouteLink>
      </>
    );
  return (
    <>
      {words.slice(0, at)}
      <RouteLink {...(linkClassName === undefined ? {} : { className: linkClassName })} to={to}>
        {link}
      </RouteLink>
      {words.slice(at + link.length)}
    </>
  );
}

/** The small heading between the kinds' block and the login rows under it. */
export function TogetherRowsHeading() {
  return <h3 className="fy-together__rows-head">Each login</h3>;
}

/** The kinds' numbers and refreshes, one block each, and the line under them. Draws nothing when there is no kind. */
export function QuotaTogether({ kinds, note, onlyNext = false, computer, check, signInTo }: QuotaTogetherProps) {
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
          <Kind
            key={kind.id}
            kind={kind}
            onlyNext={collapsed}
            {...(check === undefined ? {} : { check })}
            {...(signInTo === undefined ? {} : { signInTo })}
          />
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

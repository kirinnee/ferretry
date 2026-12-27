/**
 * WHAT IS LEFT, drawn one way: the Status page's total, its bars by type of plan and its row for each login, and the small glance
 * on a computer's first page. It reads nothing: Logins' `quotaTogether` hands over the numbers and the words, already said (the
 * shapes below are structural, so that answer is passed as it is and this part imports no plugin).
 *
 *   - ONE number on top, with its bar, what refills next and what came back today, and the one line that says how it is made.
 *   - One bar for each TYPE OF PLAN (Claude, ChatGPT, Antigravity, GLM Coding Plan): the tag of a login.
 *   - One row for each LOGIN, named by its screen name (the email where the daemon sent one), its plan as a tag, its size quiet,
 *     its 5 h and its week. A program that cannot tell what is left says so ("does not tell us") and draws NO bar: an empty bar
 *     would read as 0 or as full.
 *   - Unknown is never 0. The tone follows the number as the other bars do (25% and under warns, 10% and under is loud), and the
 *     number is always said.
 */
import { type ReactNode, useId, useState } from 'react';
import { usageTone, wholeLeft } from './login-usage.tsx';
import { RouteLink } from './route-link.tsx';
import './status-view.css';

export interface StatusScreenNameView {
  readonly name: string;
  readonly own?: string;
  readonly also?: string;
}

export interface StatusRowView {
  readonly id: string;
  readonly screen: StatusScreenNameView;
  readonly plan: string;
  readonly size?: string;
  readonly counts: boolean;
  readonly week?: number;
  readonly five?: number;
  readonly resets?: string;
  readonly fiveResets?: string;
  readonly words?: string;
  readonly reason?: string;
  readonly needs?: 'sign-in' | 'key';
  readonly paused?: true;
  readonly usedBy: number;
}

export interface StatusKindView {
  readonly id: string;
  readonly label: string;
  /** Whole percent left; absent when no login of the plan counts. */
  readonly percent?: number;
  /** How the number is made, said once: on the page where a plan is not known, else behind a small (i). */
  readonly how?: { readonly words: string; readonly onPage: boolean };
  readonly leftOut: readonly { readonly reason: string; readonly words: string }[];
}

export interface StatusTotalView {
  readonly percent?: number;
  readonly counted: number;
  readonly of: number;
  readonly missing: string;
  readonly next?: {
    readonly when: string;
    readonly points: number;
    readonly logins: number;
    readonly after: number;
  };
  readonly back?: { readonly logins: number; readonly points: number };
  readonly line: string;
}

/** "Average of 2 logins" for the small card: the total's own sentence without the second half. */
const averageShort = (total: StatusTotalView): string => total.line.split('. ')[0]?.replace(/\.$/u, '') ?? total.line;

const plural = (count: number, word: string): string => `${String(count)} ${word}${count === 1 ? '' : 's'}`;

/** "Next refresh: Thu 3:00 PM, then 66% becomes 85%": the one place that says it (the page and the card on Home). */
export const refreshWords = (total: Pick<StatusTotalView, 'percent' | 'next' | 'back'>): string | undefined => {
  if (total.percent === undefined) return undefined;
  if (total.next !== undefined)
    return `Next refresh: ${total.next.when}, then ${String(wholeLeft(total.percent))}% becomes ${String(wholeLeft(total.next.after))}%`;
  // No next step: the percent alone decides. Below 100 some time is not known (were every time known, a step would lift the number);
  // the "Back today" line alone is enough where it stands.
  if (total.back !== undefined) return undefined;
  return wholeLeft(total.percent) >= 100 ? 'All full, nothing to refresh.' : 'Next refresh: not known yet';
};

/** When a number was read, in words a person reads: "Read just now", "Read 2 min ago", "Read 3 h ago", "Read 2 days ago". */
export const readAgoWords = (at: number, now: number): string => {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return 'Read just now';
  if (minutes < 60) return `Read ${String(minutes)} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Read ${String(hours)} h ago`;
  const days = Math.floor(hours / 24);
  return `Read ${String(days)} ${days === 1 ? 'day' : 'days'} ago`;
};

/** One bar of what is LEFT. */
function Meter({ left, label }: { readonly left: number; readonly label: string }) {
  const whole = wholeLeft(left);
  return (
    <div
      aria-label={`${label}: ${String(whole)}% left`}
      className="fy-status__track"
      data-tone={usageTone(left)}
      role="img"
    >
      <span className="fy-status__fill" style={{ width: `${String(whole)}%` }} />
    </div>
  );
}

/** The big number, its bar and what refills; `action` is the one button of the page ("Check now"). */
export function StatusTotal({
  total,
  action,
  said,
  readAgo,
}: {
  readonly total: StatusTotalView;
  readonly action?: ReactNode;
  readonly said?: ReactNode;
  /** When the numbers were read ({@link readAgoWords}): a number is never shown without its time. */
  readonly readAgo?: string;
}) {
  const percent = total.percent === undefined ? undefined : wholeLeft(total.percent);
  const refresh = refreshWords(total);
  return (
    <section aria-label="What is left, over all logins" className="fy-status__total" data-status-total="">
      <div className="fy-status__top">
        <div className="fy-status__big" data-tone={total.percent === undefined ? undefined : usageTone(total.percent)}>
          {percent === undefined ? (
            <span className="fy-status__none">Not known yet</span>
          ) : (
            <>
              <span className="fy-status__num">{`${String(percent)}%`}</span>
              <span className="fy-status__left">left</span>
            </>
          )}
        </div>
      </div>
      {percent === undefined ? null : <Meter label="Left over all logins" left={percent} />}
      {refresh === undefined && total.back === undefined ? null : (
        <div className="fy-status__refill" data-status-refill="">
          {refresh === undefined ? null : <b>{refresh}</b>}
          {total.next === undefined ? null : (
            <span>{`${String(total.next.logins)} of ${String(total.of)} ${total.of === 1 ? 'login' : 'logins'}`}</span>
          )}
          {total.back === undefined ? null : (
            <span>{`Back today: +${String(total.back.points)} % (${plural(total.back.logins, 'login')}, not read yet)`}</span>
          )}
        </div>
      )}
      <p className="fy-status__line">
        {percent === undefined ? 'No login has told us yet.' : total.line}
        {total.missing === '' ? '' : ` Not counted: ${total.missing}.`}
      </p>
      {readAgo === undefined && action === undefined ? null : (
        <div className="fy-status__foot" data-status-foot="">
          {readAgo === undefined ? (
            <span />
          ) : (
            <p className="fy-status__line" data-status-read="">
              {readAgo}
            </p>
          )}
          {action}
        </div>
      )}
      {said === undefined ? null : (
        <p className="fy-status__said" role="status">
          {said}
        </p>
      )}
    </section>
  );
}

/** One bar for each type of plan: the (i) sits beside the name, the grey line on how the number is made is the LAST thing in the row. */
function PlanItem({ kind }: { readonly kind: StatusKindView }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const how = kind.how;
  const behind = how !== undefined && !how.onPage;
  return (
    <li className="fy-status__plan" data-status-plan={kind.id}>
      <span className="fy-status__plan-name">
        {kind.label}
        {behind ? (
          <button
            aria-controls={id}
            aria-expanded={open}
            aria-label={`How the ${kind.label} number is made`}
            className="fy-status__info"
            data-status-info=""
            onClick={() => setOpen(value => !value)}
            type="button"
          >
            i
          </button>
        ) : null}
      </span>
      {kind.percent === undefined ? (
        <span className="fy-status__plan-none">{kind.leftOut[0]?.words ?? 'not known yet'}</span>
      ) : (
        <>
          <Meter label={kind.label} left={kind.percent} />
          <b className="fy-status__plan-num">{`${String(wholeLeft(kind.percent))}%`}</b>
        </>
      )}
      {how === undefined ? null : (
        <p className="fy-status__plan-how" data-status-how={behind ? 'info' : 'page'} hidden={behind && !open} id={id}>
          {how.words}
        </p>
      )}
    </li>
  );
}

/** One bar for each type of plan. */
export function StatusPlans({ kinds }: { readonly kinds: readonly StatusKindView[] }) {
  if (kinds.length === 0) return null;
  return (
    <section aria-label="By plan" className="fy-status__block">
      <h2 className="fy-status__h">By plan</h2>
      <ul className="fy-status__plans">
        {kinds.map(kind => (
          <PlanItem key={kind.id} kind={kind} />
        ))}
      </ul>
    </section>
  );
}

/** One row for each login. */
export function StatusLogins({
  rows,
  signInTo,
}: {
  readonly rows: readonly StatusRowView[];
  /** Where a signed-out login is signed in (or its key added). */
  readonly signInTo?: (loginId: string) => string | undefined;
}) {
  if (rows.length === 0) return null;
  return (
    <section aria-label="Logins" className="fy-status__block">
      <h2 className="fy-status__h">Logins</h2>
      <ul className="fy-status__logins">
        {rows.map(row => {
          const to = row.reason === 'signed-out' ? signInTo?.(row.id) : undefined;
          return (
            <li className="fy-status__login" data-counts={row.counts ? '' : undefined} key={row.id}>
              <div className="fy-status__who">
                <b className="fy-status__name" title={row.screen.name}>
                  {row.screen.name}
                </b>
                <span className="fy-status__tag">{row.plan}</span>
                {row.size === undefined ? null : <span className="fy-status__quiet">{row.size}</span>}
                {row.screen.also === undefined ? null : (
                  <span className="fy-status__tag" data-quiet="">
                    {row.screen.also}
                  </span>
                )}
                {row.screen.own === undefined ? null : <span className="fy-status__quiet">{row.screen.own}</span>}
              </div>
              {row.counts ? (
                <div className="fy-status__windows">
                  {row.five === undefined ? null : (
                    <div className="fy-status__win">
                      <span>5 h</span>
                      <Meter label={`${row.screen.name}, 5 h`} left={row.five} />
                      <b>{`${String(wholeLeft(row.five))}%`}</b>
                      {row.fiveResets === undefined ? null : <span className="fy-status__when">{row.fiveResets}</span>}
                    </div>
                  )}
                  {row.week === undefined ? null : (
                    <div className="fy-status__win">
                      <span>Week</span>
                      <Meter label={`${row.screen.name}, week`} left={row.week} />
                      <b>{`${String(wholeLeft(row.week))}%`}</b>
                      {row.resets === undefined ? null : <span className="fy-status__when">{row.resets}</span>}
                    </div>
                  )}
                  {row.paused === true ? <span className="fy-status__quiet">Paused by your limit, counted</span> : null}
                </div>
              ) : (
                <p className="fy-status__why">
                  {`${row.words ?? 'not known yet'}`}
                  {to === undefined ? null : (
                    <>
                      {' · '}
                      <RouteLink className="fy-status__link" to={to}>
                        {row.needs === 'key' ? 'Add key' : 'Sign in'}
                      </RouteLink>
                    </>
                  )}
                </p>
              )}
              {row.usedBy > 1 ? (
                <span className="fy-status__quiet">{`Used by ${String(row.usedBy)} runtimes`}</span>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** The small card of a computer's first page: the number, its bar and what refills next; it leads to Status. */
export function StatusGlance({
  total,
  to,
}: {
  readonly total: StatusTotalView;
  /** Where Status is. */
  readonly to?: string;
}) {
  const percent = total.percent === undefined ? undefined : wholeLeft(total.percent);
  return (
    <div className="fy-status__glance" data-status-glance="">
      <div className="fy-status__big" data-tone={total.percent === undefined ? undefined : usageTone(total.percent)}>
        {percent === undefined ? (
          <span className="fy-status__none">Not known yet</span>
        ) : (
          <>
            <span className="fy-status__num fy-status__num--small">{`${String(percent)}%`}</span>
            <span className="fy-status__left">left</span>
          </>
        )}
      </div>
      {percent === undefined ? null : <Meter label="Left over all logins" left={percent} />}
      {refreshWords(total) === undefined ? null : (
        <p className="fy-status__glance-line">
          <b>{refreshWords(total)}</b>
          {total.next === undefined
            ? ''
            : ` · ${String(total.next.logins)} of ${String(total.of)} ${total.of === 1 ? 'login' : 'logins'}`}
        </p>
      )}
      <p className="fy-status__glance-line">
        {percent === undefined ? 'No login has told us yet.' : averageShort(total)}
        {total.missing === '' ? '' : ` · ${total.missing}`}
      </p>
      {to === undefined ? null : (
        <RouteLink className="fy-status__link" to={to}>
          Open Status
        </RouteLink>
      )}
    </div>
  );
}

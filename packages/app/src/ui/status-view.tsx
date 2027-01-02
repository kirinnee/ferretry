/**
 * WHAT IS LEFT, drawn one way: the Status page (one block for each MAKER, its logins inside) and the small card on a computer's first
 * page. It reads nothing: Logins' `quotaTogether` hands over the numbers and the words, already said (the shapes below are
 * structural, so that answer is passed as it is and this part imports no plugin).
 *
 *   - NO total over makers: Claude, Codex and the others have different plans and different weeks. A block holds the week as the
 *     large number (the week is what a person plans by), its bar, when it refills and by how much, and one grey line on how the
 *     number is made, behind a small (i) unless a plan is NOT known.
 *   - Five hours are small, and loud only when they stop the whole block now: an amber box on top, the week stays the large number.
 *   - A login: name, plan as a tag, its week bar and percent, when it refills, its five hours as one grey line.
 *   - A program that cannot tell what is left (Kiro, Antigravity, ...) is named in one quiet block "No numbers from these" and draws
 *     NO bar: an empty bar would read as 0 or as full. Unknown is never 0; the number is always said, never colour alone.
 */
import { type KeyboardEvent, type ReactNode, useId, useState } from 'react';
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
  readonly kindId: string;
  readonly screen: StatusScreenNameView;
  /** Its plan as OUR word ("Ultra", "Pro", "Plus"); absent when the plan is not known. */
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
  /** "read 3 h ago": said on the row only where the number is old. */
  readonly age?: string;
  /** Nothing but a ferret at work brings a new number. */
  readonly resting?: true;
  readonly usedBy: number;
}

export interface StatusKindView {
  readonly id: string;
  readonly label: string;
  /** Whole percent of the week left; absent when no login of the maker counts. */
  readonly percent?: number;
  /** How many sign-ins of this maker there are. */
  readonly of: number;
  readonly next?: { readonly whenShort: string; readonly points: number };
  readonly how?: { readonly words: string; readonly onPage: boolean };
  readonly fiveStop?: { readonly until: string; readonly logins: number };
  readonly leftOut: readonly { readonly reason: string; readonly words?: string }[];
}

const plural = (count: number, word: string): string => `${String(count)} ${word}${count === 1 ? '' : 's'}`;
const capital = (words: string): string => `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
/** "fresh again 1:20 PM" is how the data says a time; the page says "back at 1:20 PM" / "full at ...". */
const clockOf = (fresh: string): string => fresh.replace(/^fresh again /u, '');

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

/** What the logins of unknown size used, in percent of ONE week of each (a sum over them), by the quarter hour, the hour and the day. */
export interface StatusApartView {
  readonly quarters: readonly number[];
  readonly hours: readonly number[];
  readonly days: readonly number[];
  /** A used amount in words: "40% of one week". */
  readonly words: (percent: number) => string;
}

/**
 * How fast a maker's week is spent, in CREDITS (the daemon keeps the readings; the page draws the last day by the quarter hour, the last 24
 * hours by the hour and the last 14 days by the day, one at a time).
 */
export interface StatusBurnView {
  /** Credits used in each of the last 96 quarter hours, oldest first, the last being the quarter of now. */
  readonly quarters: readonly number[];
  /** The same for each of the last 24 hours. */
  readonly hours: readonly number[];
  /** The same for the last 14 days, the last bar being today. */
  readonly days: readonly number[];
  /** What one credit is: "1 credit = a week of Claude Pro ($20)". */
  readonly unit: string;
  /** A used amount in words, made by the owner of the unit ("0.5 credits, 6%"): never finer than what was read. */
  readonly words: (credits: number) => string;
  /** Whether a login of known size is counted: the bars in credits are drawn only then (the page never guesses it from the numbers). */
  readonly sized: boolean;
  /** The logins whose size is not known, drawn by themselves in percent of one week and never weighed into the credits; absent where there are none. */
  readonly apart?: StatusApartView;
  /** "In the last 7 full days you used 14 credits; you have 80 a week." Absent where it cannot be said. */
  readonly line?: string;
  /** The words of each bar, oldest first ("Sat 3:15 PM", "Sat 3 PM", "Today"): what a press, a hover or an arrow key says first. */
  readonly quarterLabels: readonly string[];
  readonly hourLabels: readonly string[];
  readonly dayLabels: readonly string[];
  /** The first bar that was read: the ones before it are drawn as not read, never as nothing used. */
  readonly quarterFrom: number;
  readonly hourFrom: number;
  readonly dayFrom: number;
}

/** What a maker's credits say on the page: the left of the total, when it comes back, what a credit is, who is counted apart. */
export interface StatusCreditsView {
  /** "62.5 of 80 credits left"; absent where no login has a known size. */
  readonly line?: string;
  /** The whole percent of the total left: where it is here it IS the big number and its bar, and the count of logins gives way. */
  readonly percent?: number;
  /** "Tue 9:00 AM: 78% becomes 90%": the next refresh, by credits. */
  readonly becomes?: string;
  /** "Tue 9:00 AM +7.0 (9%)", in order of time. */
  readonly back: readonly string[];
  readonly unit: string;
  /** The quiet line that says how the sizes were made ("Codex by price: ..."); absent where the maker's own sizes stand. */
  readonly note?: string;
  /** "Size not known for cal, dan: counted apart": it stands once on the page. */
  readonly notKnown?: string;
  /** How many logins the credits are made of: where it is smaller than the maker's logins, the big number says "N of M logins", whatever the reason. */
  readonly counted: number;
}

/** One row of bars: the height is the share of the tallest bar (never taller than the box), with the numbers said beside it. */
function Bars({
  title,
  values,
  labels,
  words,
  firstRead,
  from,
  to,
}: {
  readonly title: string;
  /** The words of each bar. */
  readonly labels: readonly string[];
  readonly values: readonly number[];
  readonly words: (credits: number) => string;
  /** The first bar that was read. */
  readonly firstRead: number;
  readonly from: string;
  readonly to: string;
}) {
  const total = values.reduce((sum, value, index) => (index < firstRead ? sum : sum + value), 0);
  // Each row is drawn against its OWN tallest bar: a day under one credit must not draw every bar at the minimum.
  const tallest = Math.max(...values) > 0 ? Math.max(...values) : 1;
  // The bar a press, a hover or an arrow key is on: its words and its number are said under the bars (and are its title).
  const [picked, setPicked] = useState<number | undefined>(undefined);
  const last = values.length - 1;
  const say = (index: number): string => {
    const label = labels[index] ?? '';
    const value = values[index] ?? 0;
    if (index < firstRead) return `${label}: not read`;
    return value <= 0 ? `${label}: nothing used` : `${label}: ${words(value)}`;
  };
  const onKey = (event: KeyboardEvent): void => {
    const to =
      event.key === 'ArrowRight' || event.key === 'ArrowUp'
        ? Math.min(last, (picked ?? -1) + 1)
        : event.key === 'ArrowLeft' || event.key === 'ArrowDown'
          ? Math.max(0, (picked ?? last + 1) - 1)
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? last
              : undefined;
    if (event.key === 'Escape') setPicked(undefined);
    if (to === undefined) return;
    event.preventDefault();
    setPicked(to);
  };
  return (
    <div className="fy-status__burn" data-status-burn="">
      <p className="fy-status__burn-title">
        <span>{title}</span>
        <b>{total === 0 ? 'Nothing' : words(total)}</b>
      </p>
      {/* One tab stop for the whole row; the arrow keys walk the bars, a press or a hover says one. */}
      {/* biome-ignore lint/a11y/useSemanticElements: a row of bars read with the arrow keys is a group, not a form fieldset */}
      <div
        aria-label={`${title}: ${total === 0 ? 'nothing used' : words(total)}. Arrow keys read each bar.`}
        className="fy-status__bars"
        // biome-ignore lint/a11y/noStaticElementInteractions: the row takes the arrow keys and the mouse leaving; a bar says itself on a press or a hover
        onBlur={() => setPicked(undefined)}
        onFocus={() => setPicked(current => current ?? last)}
        onKeyDown={onKey}
        onMouseLeave={() => setPicked(undefined)}
        role="group"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the row is the ONE tab stop that the arrow keys walk through
        tabIndex={0}
        style={{ gridTemplateColumns: `repeat(${String(values.length)}, minmax(0, 1fr))` }}
      >
        {values.map((value, index) => (
          // biome-ignore lint/a11y/noStaticElementInteractions: a bar says itself on a hover or a press; the row it sits in is the keyboard's way in
          <span
            className="fy-status__bar"
            data-picked={index === picked ? '' : undefined}
            data-unread={index < firstRead ? '' : undefined}
            onMouseEnter={() => setPicked(index)}
            onPointerDown={() => setPicked(index)}
            title={say(index)}
            // biome-ignore lint/suspicious/noArrayIndexKey: the bars are a fixed row in time order
            key={index}
          >
            {index < firstRead ? null : (
              <i style={{ height: `${String(value <= 0 ? 0 : Math.max(4, Math.round((value / tallest) * 100)))}%` }} />
            )}
          </span>
        ))}
      </div>
      <p aria-live="polite" className="fy-status__burn-pick" data-status-burn-pick="" role="status">
        {picked === undefined ? null : say(picked)}
      </p>
      <p className="fy-status__burn-axis">
        <span>{from}</span>
        <span>{to}</span>
      </p>
    </div>
  );
}

const STEPS = [
  { id: 'quarter', name: '15 min' },
  { id: 'hour', name: 'Hour' },
  { id: 'day', name: 'Day' },
] as const;

/** The row of bars of the chosen step: the quarters, the hours or the days of one unit; the labels and the first read bar are the same for all. */
function BarsOf({
  step,
  quarters,
  hours,
  days,
  words,
  suffix,
  view,
}: {
  readonly step: (typeof STEPS)[number]['id'];
  readonly quarters: readonly number[];
  readonly hours: readonly number[];
  readonly days: readonly number[];
  readonly words: (amount: number) => string;
  /** Said after the title ("Last 24 hours, logins apart"). */
  readonly suffix: string;
  readonly view: StatusBurnView;
}) {
  return step === 'quarter' ? (
    <Bars
      firstRead={view.quarterFrom}
      from="24 hours ago"
      labels={view.quarterLabels}
      title={`Last 24 hours, by 15 minutes${suffix}`}
      to="Now"
      values={quarters}
      words={words}
    />
  ) : step === 'hour' ? (
    <Bars
      firstRead={view.hourFrom}
      from="24 hours ago"
      labels={view.hourLabels}
      title={`Last 24 hours${suffix}`}
      to="Now"
      values={hours}
      words={words}
    />
  ) : (
    <Bars
      firstRead={view.dayFrom}
      from="14 days ago"
      labels={view.dayLabels}
      title={`Last 14 days${suffix}`}
      to="Today"
      values={days}
      words={words}
    />
  );
}

/** The spending of one maker in credits: bars by the quarter hour, the hour or the day (one at a time), and the one line of what that means. */
function Burn({ burn }: { readonly burn: StatusBurnView }) {
  const [step, setStep] = useState<(typeof STEPS)[number]['id']>('hour');
  const name = useId();
  return (
    <div className="fy-status__spend" data-status-spend="">
      <h3 className="fy-status__sub">Used</h3>
      <div aria-label="Step of the bars" className="fy-status__steps" data-status-steps="" role="radiogroup">
        {STEPS.map(each => (
          <label className="fy-status__step" data-on={each.id === step ? '' : undefined} key={each.id}>
            <input
              checked={each.id === step}
              name={name}
              onChange={() => setStep(each.id)}
              type="radio"
              value={each.id}
            />
            {each.name}
          </label>
        ))}
      </div>
      {burn.sized ? (
        <BarsOf
          days={burn.days}
          hours={burn.hours}
          quarters={burn.quarters}
          step={step}
          suffix=""
          view={burn}
          words={burn.words}
        />
      ) : null}
      {burn.apart === undefined ? null : (
        <BarsOf
          days={burn.apart.days}
          hours={burn.apart.hours}
          quarters={burn.apart.quarters}
          step={step}
          suffix={burn.sized ? ', size not known' : ''}
          view={burn}
          words={burn.apart.words}
        />
      )}
      {burn.line === undefined ? null : <p className="fy-status__small">{burn.line}</p>}
    </div>
  );
}

/** What a maker has in credits: the left of the total and its percent, when it comes back, what a credit is. */
function Credits({ credits }: { readonly credits: StatusCreditsView }) {
  // Nothing of this maker is counted in credits (every login of it is of unknown size): there is no credit to explain and nobody to be apart from.
  if (credits.counted === 0) return null;
  return (
    <div className="fy-status__credits" data-status-credits="">
      {credits.line === undefined ? null : <p className="fy-status__credits-line">{credits.line}</p>}
      {credits.back.length === 0 ? null : (
        <p className="fy-status__small" data-status-credits-back="">
          {`Comes back: ${[...credits.back.slice(0, 2), ...(credits.back.length > 2 ? ['and more'] : [])].join(' · ')}`}
        </p>
      )}
      <p className="fy-status__small" data-status-credits-unit="">
        {credits.unit}
      </p>
      {credits.note === undefined ? null : (
        <p className="fy-status__small" data-status-credits-note="">
          {credits.note}
        </p>
      )}
      {credits.notKnown === undefined ? null : <p className="fy-status__small">{credits.notKnown}</p>}
    </div>
  );
}

/** One bar of what is LEFT. */
function Meter({
  left,
  label,
  thin = false,
}: {
  readonly left: number;
  readonly label: string;
  readonly thin?: boolean;
}) {
  const whole = wholeLeft(left);
  return (
    <div
      aria-label={`${label}: ${String(whole)}% left`}
      className="fy-status__track"
      data-thin={thin ? '' : undefined}
      data-tone={usageTone(left)}
      role="img"
    >
      <span className="fy-status__fill" style={{ width: `${String(whole)}%` }} />
    </div>
  );
}

/** The words of a maker with no number: the true reason where every login of it is signed out or switched off, else "Not known yet". */
const whyNone = (kind: StatusKindView): string => {
  const first = kind.leftOut[0];
  const plain =
    kind.leftOut.length > 0 && kind.leftOut.every(out => out.reason === 'signed-out' || out.reason === 'switched-off');
  return plain && first?.words !== undefined ? capital(first.words) : 'Not known yet';
};

/** "Mon 3:00 PM: 35% becomes 85%": what the next refresh gives back. */
const refreshLine = (kind: StatusKindView): string | undefined =>
  kind.percent === undefined || kind.next === undefined
    ? undefined
    : `${kind.next.whenShort}: ${String(wholeLeft(kind.percent))}% becomes ${String(Math.min(100, wholeLeft(kind.percent) + kind.next.points))}%`;

/** The five hours of a login, in four plain ways, or nothing where they are not known. Ultra has none, and says so. */
function fiveWords(row: StatusRowView): { readonly words: string; readonly amber: boolean } | undefined {
  // Not read (or just refilled) is not "no limit": where we do not know, we say nothing.
  if (row.five === undefined) return undefined;
  const left = wholeLeft(row.five);
  const at = row.fiveResets === undefined ? undefined : clockOf(row.fiveResets);
  if (left <= 0)
    return { words: at === undefined ? 'Five hours empty' : `Five hours empty, back at ${at}`, amber: true };
  return {
    words:
      at === undefined || left >= 100
        ? `Five hours: ${String(left)}% left`
        : `Five hours: ${String(left)}% left, full at ${at}`,
    amber: false,
  };
}

function Login({
  row,
  tag,
  signInTo,
}: {
  readonly row: StatusRowView;
  readonly tag?: string;
  readonly signInTo?: (loginId: string) => string | undefined;
}) {
  const five = row.counts ? fiveWords(row) : undefined;
  const to = row.reason === 'signed-out' ? signInTo?.(row.id) : undefined;
  return (
    <li className="fy-status__login" data-counts={row.counts ? '' : undefined}>
      <div className="fy-status__who">
        <b className="fy-status__name" title={row.screen.name}>
          {row.screen.name}
        </b>
        {tag === undefined ? null : <span className="fy-status__tag">{tag}</span>}
        {row.screen.also === undefined ? null : (
          <span className="fy-status__tag" data-quiet="">
            {row.screen.also}
          </span>
        )}
      </div>
      {row.counts ? (
        <>
          {row.week === undefined ? null : (
            <div className="fy-status__win">
              <Meter label={`${row.screen.name}, week`} left={row.week} thin />
              <b>{`${String(wholeLeft(row.week))}%`}</b>
            </div>
          )}
          <p className="fy-status__small" data-status-login-line="">
            {row.resets === undefined ? null : (
              <span>
                {`${row.week !== undefined && wholeLeft(row.week) <= 0 ? 'Used up, refills' : 'Refills'} ${clockOf(row.resets)}`}
              </span>
            )}
            {row.resets !== undefined && five !== undefined && !five.amber ? ' · ' : null}
            {five === undefined || five.amber ? null : <span>{five.words}</span>}
          </p>
          {five?.amber === true ? (
            <p className="fy-status__amber" data-status-five-empty="">
              {five.words}
            </p>
          ) : null}
          {row.age === undefined ? null : (
            <p className="fy-status__small" data-status-age="">
              {`${capital(row.age)}${row.resting === true ? ', read again when a ferret uses it' : ''}`}
            </p>
          )}
          {row.paused === true ? <p className="fy-status__small">Paused by your limit, counted</p> : null}
        </>
      ) : (
        <p className="fy-status__small">
          {`${capital(row.words ?? 'not known yet')}, not counted.`}
          {row.resting === true && row.reason !== 'switched-off' ? ' Read again when a ferret uses it.' : null}
          {to === undefined ? null : (
            <>
              {' '}
              <RouteLink className="fy-status__link" to={to}>
                {row.needs === 'key' ? 'Add key' : 'Sign in'}
              </RouteLink>
            </>
          )}
        </p>
      )}
      {row.usedBy > 1 ? <p className="fy-status__small">{`Used by ${String(row.usedBy)} runtimes`}</p> : null}
    </li>
  );
}

/** The tag of a login: its plan, or "Plan not known" where Claude's plan could not be read. A maker with no plans says none. */
const tagOf = (kind: StatusKindView, row: StatusRowView): string | undefined =>
  row.size ?? (kind.id === 'claude' ? 'Plan not known' : undefined);

function Maker({
  kind,
  rows,
  signInTo,
  burn,
  credits,
}: {
  readonly kind: StatusKindView;
  readonly rows: readonly StatusRowView[];
  readonly burn?: StatusBurnView;
  readonly credits?: StatusCreditsView;
  readonly signInTo?: (loginId: string) => string | undefined;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  // Where the sizes are known the credits ARE the number (one percent, not two); only where none is, the count of logins stays.
  const inCredits = credits?.percent !== undefined;
  const percent = inCredits ? credits.percent : kind.percent === undefined ? undefined : wholeLeft(kind.percent);
  const refresh = inCredits ? credits.becomes : refreshLine(kind);
  const ultra = kind.id === 'claude' && rows.some(row => row.size === 'Ultra');
  const how =
    kind.how === undefined || inCredits
      ? undefined
      : ultra
        ? `${kind.how.words} Ultra was called Max 20x until 30 October.`
        : kind.how.words;
  const behind = how !== undefined && kind.how?.onPage !== true;
  return (
    <section aria-label={kind.label} className="fy-status__maker" data-status-maker={kind.id}>
      <div className="fy-status__head">
        <h2 className="fy-status__h">{kind.label}</h2>
        <span className="fy-status__count">{plural(kind.of, 'login')}</span>
      </div>
      {kind.fiveStop === undefined ? null : (
        <p className="fy-status__amber fy-status__stop" data-status-stop="" role="status">
          {`${kind.label} waits until ${kind.fiveStop.until}. The five hours are used up at every login that still has a week.`}
        </p>
      )}
      {percent === undefined ? (
        <p className="fy-status__none">{whyNone(kind)}</p>
      ) : (
        <>
          <div className="fy-status__big" data-tone={usageTone(percent)}>
            <span className="fy-status__num">{`${String(percent)}%`}</span>
            <span className="fy-status__left">
              {inCredits && credits.counted < kind.of
                ? `left this week, ${String(credits.counted)} of ${String(kind.of)} logins`
                : 'left this week'}
            </span>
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
          </div>
          <Meter label={`${kind.label}, week`} left={percent} />
          <p className="fy-status__refresh" data-status-refresh="">
            {refresh ?? (percent >= 100 ? 'All full, nothing to refresh.' : 'Next refresh: not known yet')}
          </p>
        </>
      )}
      {how === undefined ? null : (
        <p className="fy-status__small" hidden={behind && !open} id={id}>
          {how}
        </p>
      )}
      {credits === undefined ? null : <Credits credits={credits} />}
      {burn === undefined ? null : <Burn burn={burn} />}
      <ul className="fy-status__logins">
        {rows.map(row => (
          <Login key={row.id} row={row} signInTo={signInTo} tag={tagOf(kind, row)} />
        ))}
      </ul>
    </section>
  );
}

/** The makers that cannot tell what is left: one quiet block, names only. */
function NoNumbers({ rows }: { readonly rows: readonly StatusRowView[] }) {
  return (
    <section aria-label="No numbers from these" className="fy-status__maker" data-quiet="" data-status-none="">
      <h2 className="fy-status__h">No numbers from these</h2>
      {rows.map(row => (
        <p className="fy-status__small" key={row.id}>
          {row.screen.name}
        </p>
      ))}
    </section>
  );
}

/** The page: when it was read and the one button, then a block for each maker (two columns where wide, one under the other on a phone). */
export function StatusMakers({
  kinds,
  rows,
  action,
  said,
  readAgo,
  signInTo,
  burn,
  credits,
}: {
  readonly kinds: readonly StatusKindView[];
  readonly rows: readonly StatusRowView[];
  /** How fast each maker's week is spent, by maker id; a maker with none draws no bars. */
  readonly burn?: ReadonlyMap<string, StatusBurnView>;
  /** What each maker has in credits, by maker id; a maker with none says nothing of credits. */
  readonly credits?: ReadonlyMap<string, StatusCreditsView>;
  /** The one button of the page ("Check now"). */
  readonly action?: ReactNode;
  readonly said?: ReactNode;
  /** When the numbers were read ({@link readAgoWords}): a number is never shown without its time. */
  readonly readAgo?: string;
  /** Where a signed-out login is signed in (or its key added). */
  readonly signInTo?: (loginId: string) => string | undefined;
}) {
  const silent = (kind: StatusKindView): boolean =>
    kind.percent === undefined && kind.leftOut.length > 0 && kind.leftOut.every(out => out.reason === 'does-not-tell');
  const speaking = kinds.filter(kind => !silent(kind));
  const quiet = rows.filter(row => kinds.some(kind => silent(kind) && kind.id === row.kindId));
  return (
    <div className="fy-status-view" data-status="">
      {readAgo === undefined && action === undefined ? null : (
        <div className="fy-status__foot" data-status-foot="">
          {readAgo === undefined ? (
            <span />
          ) : (
            <p className="fy-status__small" data-status-read="">
              {readAgo}
            </p>
          )}
          {action}
        </div>
      )}
      {said === undefined ? null : (
        <p className="fy-status__small" role="status">
          {said}
        </p>
      )}
      <div className="fy-status__makers">
        {speaking.map(kind => (
          <Maker
            burn={burn?.get(kind.id)}
            credits={credits?.get(kind.id)}
            key={kind.id}
            kind={kind}
            rows={rows.filter(row => row.kindId === kind.id)}
            signInTo={signInTo}
          />
        ))}
        {quiet.length === 0 ? null : <NoNumbers rows={quiet} />}
      </div>
    </div>
  );
}

/** The small card of a computer's first page: "Left this week", a line for each maker that has a number. No sum. It leads to Status. */
export function StatusMakersGlance({
  kinds,
  credits,
  to,
}: {
  readonly kinds: readonly StatusKindView[];
  /** What each maker has in credits, by maker id: where it is, the credits ARE the number (Home and Status say the same one). */
  readonly credits?: ReadonlyMap<string, StatusCreditsView>;
  /** Where Status is. */
  readonly to?: string;
}) {
  const numbered = kinds.filter(kind => kind.percent !== undefined || credits?.get(kind.id)?.percent !== undefined);
  return (
    <div className="fy-status__glance" data-status-glance="">
      <h3 className="fy-status__h">Left this week</h3>
      {numbered.length === 0 ? <p className="fy-status__small">No login has told us yet.</p> : null}
      {numbered.map(kind => {
        const mine = credits?.get(kind.id);
        const inCredits = mine?.percent !== undefined;
        const percent = inCredits ? mine.percent : wholeLeft(kind.percent ?? 0);
        const refresh = inCredits ? mine.becomes : refreshLine(kind);
        return (
          <div className="fy-status__glance-row" data-status-glance-maker={kind.id} key={kind.id}>
            <span className="fy-status__glance-name">{kind.label}</span>
            <Meter label={`${kind.label}, week`} left={percent} thin />
            <b>{`${String(percent)}%`}</b>
            {inCredits && mine.counted < kind.of ? (
              <span className="fy-status__small">{`${String(mine.counted)} of ${String(kind.of)} logins`}</span>
            ) : null}
            {kind.fiveStop === undefined ? (
              refresh === undefined ? null : (
                <span className="fy-status__small">{refresh}</span>
              )
            ) : (
              <span className="fy-status__amber">{`Waits until ${kind.fiveStop.until}`}</span>
            )}
          </div>
        );
      })}
      {to === undefined ? null : (
        <RouteLink className="fy-status__link" to={to}>
          Open Status
        </RouteLink>
      )}
    </div>
  );
}

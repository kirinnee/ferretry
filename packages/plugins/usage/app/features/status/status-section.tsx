/**
 * STATUS: "what do I have left?" on this computer, from ONE pure function (`quotaTogether`, Logins' contract) over `GET /v1/logins`
 * and nothing else. Insights says what was USED; this says what is LEFT, so the two never show the same number.
 *
 * One total on top (each login that tells us counts the same), one bar for each type of plan, one row for each login. It reads once
 * when the page opens, after a person's press of "Check now", when the computer says a login changed, and when the list it holds is
 * {@link LIST_OLD_MS} old while the page is open: no new route, nothing stored. Nothing is added
 * across computers (the same account can be signed in on two of them), so another computer's Status is its own page.
 */
import {
  type BackgroundRead,
  daemonSettingsHref,
  isOfNow,
  type RereadClient,
  useAnswersSince,
  useReread,
  whenEvent,
} from '@ferretry/app';
import {
  ActionButton,
  readAgoWords,
  RouteLink,
  type StatusBurnView,
  type StatusApartView,
  StatusMakers,
} from '@ferretry/app/ui';
import {
  barsOf,
  barStarts,
  checkTogetherKind,
  type CreditsKind,
  creditsOf,
  creditText,
  creditViews,
  firstRead,
  type LoginBurn,
  LoginBurnSchema,
  fullDaysUsed,
  LoginChanged,
  type LoginList,
  LoginListSchema,
  type LoginView,
  LoginViewSchema,
  quotaTogether,
  signInsHash,
} from '@ferretry/plugin-logins/contract';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import type { DaemonConnection, UsageClient } from '../../shell.ts';
import { analyticsErrorMessage } from '../analytics/analytics-response-view.tsx';

/** The daemon's burn points are percents of an Ultra week, which is ten credits. */
const POINTS_PER_CREDIT = 10;

/** An open page reads its list again when it is this old: the computer reads each login's number about as often. */
export const LIST_OLD_MS = 15 * 60_000;

/** An open page whose read failed tries again by itself after this long. */
export const TRY_AGAIN_MS = 60_000;

/** A page with no event feed hears nothing. */
const NO_EVENTS: RereadClient = {};

/** Reads one machine's logins. */
type LoginsRequest = (connection: DaemonConnection, call?: BackgroundRead) => Promise<LoginList>;

/** The default read: this daemon's own `GET /v1/logins`. */
export const fetchLogins = async (client: UsageClient, call?: BackgroundRead): Promise<LoginList> =>
  LoginListSchema.parse(await client.call('GET /v1/logins', call));

/** The default read of how fast the weeks are spent: this daemon's own `GET /v1/logins/burn`. */
export const fetchBurn = async (client: UsageClient): Promise<LoginBurn> =>
  LoginBurnSchema.parse(await client.call('GET /v1/logins/burn'));

/** A used amount of credits in words: "0.5 credits, 6%" of the maker's total where it has one; never finer than what was read. */
export const usedWords = (credits: number, total: number | undefined): string => {
  const amount = creditText(credits);
  const words = amount === '0' ? '<0.01 credits' : `${amount} credit${amount === '1' ? '' : 's'}`;
  if (total === undefined || total <= 0) return words;
  const percent = (credits / total) * 100;
  return `${words}, ${percent > 0 && percent < 1 ? '<1' : String(Math.round(percent))}%`;
};

/** A used amount of a login of unknown size, in words: percent of ONE week of its own, never finer than what was read. */
const apartWords = (percent: number): string =>
  percent > 0 && percent < 1 ? '<1% of one week' : `${String(Math.round(percent))}% of one week`;

/** What the logins of unknown size used, in percent of one week of each, by the viewer's quarter hours, hours and days. */
function apartOf(rises: LoginBurn['makers'][number]['apart'], now: number, zone?: string): StatusApartView {
  const { quarters, hours, days } = barsOf(rises, now, zone);
  return { quarters, hours, days, words: apartWords };
}

/**
 * What the bars say for each maker, in the viewer's own quarter hours, hours and days, in CREDITS (the daemon sends the climbs, not the
 * bars; its points are percents of an Ultra week, ten credits). `credits` says what each maker's total is, for the percent of it.
 */
export function burnViews(
  burn: LoginBurn,
  credits: readonly CreditsKind[],
  now: number,
  zone?: string,
): ReadonlyMap<string, StatusBurnView> {
  const views = new Map<string, StatusBurnView>();
  const inCredits = (points: readonly number[]): readonly number[] => points.map(each => each / POINTS_PER_CREDIT);
  for (const maker of burn.makers) {
    const { quarters, hours, days } = barsOf(maker.rises, now, zone);
    const mine = credits.find(each => each.id === maker.kind);
    const total = mine?.total;
    // Nothing was read before `since`: those bars are drawn as not read, and the sentence counts only the full days that were read.
    const read = firstRead(maker.since, now, zone);
    const lately = fullDaysUsed(days, read.day);
    const used = lately === undefined ? undefined : Math.round((lately.points / POINTS_PER_CREDIT) * 10) / 10;
    const sinceWords =
      maker.since === undefined
        ? 'Counting starts with the next reading.'
        : `Counted since ${new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', ...(zone === undefined ? {} : { timeZone: zone }) }).format(maker.since)}. The last days are said once a day is whole.`;
    const line =
      lately === undefined || used === undefined
        ? sinceWords
        : used === 0 || maker.held <= 0
          ? undefined
          : `In the last ${lately.count === 1 ? '1 full day' : `${String(lately.count)} full days`} you used ${creditText(used)} ${used === 1 ? 'credit' : 'credits'}; you have ${creditText(maker.held * POINTS_PER_CREDIT)} a week.`;
    // What a press or a hover on a bar says first: its quarter, hour or day, in the viewer's own zone.
    const starts = barStarts(now, zone);
    const words = (format: Intl.DateTimeFormatOptions) => (at: number) =>
      new Intl.DateTimeFormat('en-US', { ...format, ...(zone === undefined ? {} : { timeZone: zone }) })
        .format(at)
        .replace(/\u202f/gu, ' ');
    views.set(maker.kind, {
      quarters: inCredits(quarters),
      hours: inCredits(hours),
      days: inCredits(days),
      quarterLabels: starts.quarters.map(words({ weekday: 'short', hour: 'numeric', minute: '2-digit' })),
      hourLabels: starts.hours.map(words({ weekday: 'short', hour: 'numeric' })),
      dayLabels: starts.days.map((at, index) =>
        index === starts.days.length - 1 ? 'Today' : words({ weekday: 'short', month: 'short', day: 'numeric' })(at),
      ),
      quarterFrom: read.quarter,
      hourFrom: read.hour,
      dayFrom: read.day,
      unit: mine?.unit ?? '',
      words: credits => usedWords(credits, total),
      sized: maker.sized.length > 0,
      ...(maker.unknownSize.length === 0 ? {} : { apart: apartOf(maker.apart, now, zone) }),
      ...(line === undefined ? {} : { line }),
    });
  }
  return views;
}

/** A person's "Check now" on one login of one computer: `POST /v1/logins/:loginId/check`. Only a press calls it. */
type LoginCheck = (connection: DaemonConnection, loginId: string) => Promise<LoginView>;

/** The default check: this daemon's own route, the one Logins' Check now button uses. */
export const checkLoginOn = async (client: UsageClient, loginId: string): Promise<LoginView> =>
  LoginViewSchema.parse(await client.call('POST /v1/logins/:loginId/check', { params: { loginId }, body: {} }));

type Read =
  | { readonly status: 'reading' }
  /** `leftAt` is when the read LEFT, which is what decides whether it is of now (`isOfNow`). */
  | { readonly status: 'answered'; readonly list: LoginList; readonly leftAt: number }
  | { readonly status: 'failed' };

export interface StatusSectionProps {
  readonly connection: DaemonConnection;
  readonly request: LoginsRequest;
  /** The computer's event feed: a login that changed is drawn without a reload. Absent: the page hears nothing. */
  readonly events?: RereadClient;
  readonly checkLogin: LoginCheck;
  /** Reads how fast the weeks are spent; absent: no bars. A failed read draws none and says nothing else. */
  readonly readBurn?: (connection: DaemonConnection) => Promise<LoginBurn>;
  readonly now: () => Date;
  /** The zone times are said in. */
  readonly timeZone?: string;
  /** A sign-in without a login record stands beside this section (`machine-left.tsx`): then "No logins yet" would be wrong. */
  readonly besideOthers?: boolean;
}

export function StatusSection(props: StatusSectionProps) {
  const { connection, request, checkLogin, readBurn, now, timeZone } = props;
  const [read, setRead] = useState<Read>({ status: 'reading' });
  /** When the page's last read by itself failed; `undefined` after one that answered. */
  const [failedAt, setFailedAt] = useState<number | undefined>(undefined);
  const [burn, setBurn] = useState<LoginBurn | undefined>(undefined);
  const [said, setSaid] = useState<ReactNode>(undefined);
  const daemonId = connection.daemonId;
  // biome-ignore lint/correctness/useExhaustiveDependencies: another computer starts the read over
  useEffect(() => {
    let live = true;
    setRead({ status: 'reading' });
    setFailedAt(undefined);
    const leftAt = now().getTime();
    request(connection).then(
      list => live && setRead({ status: 'answered', list, leftAt }),
      () => {
        if (!live) return;
        setRead({ status: 'failed' });
        setFailedAt(now().getTime());
      },
    );
    return () => {
      live = false;
    };
  }, [daemonId, request]);

  // The spending is read once with the page, and again when a person presses Check now: a failed read draws no bars.
  // biome-ignore lint/correctness/useExhaustiveDependencies: another computer starts the read over
  useEffect(() => {
    if (readBurn === undefined) return;
    let live = true;
    setBurn(undefined);
    readBurn(connection).then(
      value => live && setBurn(value),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [daemonId, readBurn]);

  // The words "Read 2 min ago" move on by themselves.
  const [tick, setTick] = useState(() => now().getTime());
  useEffect(() => {
    const every = setInterval(() => setTick(now().getTime()), 30_000);
    return () => clearInterval(every);
  }, [now]);

  // An app left open does not keep an old number: when the tab is shown again, when the computer comes back, and when the list itself is
  // old, it is read again. The old list stays on screen meanwhile, with its time on it. A read that failed is tried again a minute later.
  const since = useAnswersSince(() => now().getTime());
  const answeredAt = read.status === 'answered' ? read.leftAt : undefined;
  const old = answeredAt !== undefined && tick - answeredAt >= LIST_OLD_MS;
  const failed = read.status === 'failed';
  const again = failedAt !== undefined && tick - failedAt >= TRY_AGAIN_MS;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a read that is not of now is asked for once more
  useEffect(() => {
    // The minute after a failure holds only while nothing new happened: the computer back, or the tab shown again, reads at once.
    if (failedAt !== undefined && !again && isOfNow(failedAt, since)) return;
    if (answeredAt === undefined ? !failed : isOfNow(answeredAt, since) && !old) return;
    let live = true;
    const leftAt = now().getTime();
    request(connection).then(
      list => {
        if (!live) return;
        setRead({ status: 'answered', list, leftAt });
        setFailedAt(undefined);
      },
      () => live && setFailedAt(now().getTime()),
    );
    return () => {
      live = false;
    };
  }, [since, answeredAt, old, failed, again]);

  // A login signed in, renewed or switched somewhere else is drawn as it is now. A read that left earlier never replaces a later one.
  useReread(props.events ?? NO_EVENTS, [whenEvent(LoginChanged)], async call => {
    const leftAt = now().getTime();
    const list = await request(connection, call);
    if (call.signal.aborted) return;
    setRead(held => (held.status === 'answered' && held.leftAt > leftAt ? held : { status: 'answered', list, leftAt }));
  });

  const link = daemonSettingsHref(daemonId, 'logins', 'logins');
  const together = read.status === 'answered' ? quotaTogether(read.list.logins, now().getTime(), timeZone) : undefined;
  const credits = read.status === 'answered' ? creditsOf(read.list.logins, now().getTime(), timeZone) : undefined;
  const checkIds = together?.total.checkIds;
  const signedOut = together?.rows.some(row => row.reason === 'signed-out') === true;

  // One press reads every login nobody has measured, one after another, then this computer's list once more.
  const check = useCallback(async (): Promise<void> => {
    setSaid(undefined);
    const result = await checkTogetherKind(
      checkIds ?? [],
      { check: loginId => checkLogin(connection, loginId), said: analyticsErrorMessage, now: () => now().getTime() },
      { signedOut },
    );
    const fresh = await request(connection).catch(() => undefined);
    if (fresh !== undefined) {
      const at = now().getTime();
      setRead({ status: 'answered', list: fresh, leftAt: at });
      // The week may have moved: the spending is read once more, and a failed read keeps the bars that were.
      readBurn?.(connection).then(
        value => setBurn(value),
        () => undefined,
      );
    }
    if (result.kind !== 'number') setSaid(result.words);
  }, [checkIds, checkLogin, connection, now, readBurn, request, signedOut]);

  if (read.status === 'reading')
    return (
      <p className="m-0 text-meta text-muted" role="status">
        Reading your logins…
      </p>
    );
  if (together === undefined)
    return (
      <p className="m-0 text-meta text-muted" role="status">
        Could not read your logins just now.
      </p>
    );
  if (together.rows.length === 0 && props.besideOthers === true) return null;
  if (together.rows.length === 0)
    return (
      <p className="m-0 text-meta text-muted" data-status-empty="">
        No logins yet.{' '}
        <RouteLink className="font-semibold text-accent underline" to={link}>
          Add a login
        </RouteLink>
      </p>
    );
  return (
    <StatusMakers
      burn={burn === undefined ? undefined : burnViews(burn, credits ?? [], now().getTime(), timeZone)}
      credits={credits === undefined ? undefined : creditViews(credits)}
      action={
        checkIds === undefined || checkIds.length === 0 ? undefined : (
          <ActionButton busyLabel="Checking…" onAction={check} variant="secondary">
            Check now
          </ActionButton>
        )
      }
      kinds={together.kinds}
      readAgo={
        together.total.oldestReadAt === undefined
          ? undefined
          : readAgoWords(together.total.oldestReadAt, Math.max(tick, now().getTime()))
      }
      rows={together.rows}
      said={said}
      signInTo={loginId => `${link}${signInsHash(daemonId, loginId)}`}
    />
  );
}

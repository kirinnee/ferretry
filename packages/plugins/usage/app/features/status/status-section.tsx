/**
 * STATUS: "what do I have left?" on this computer, from ONE pure function (`quotaTogether`, Logins' contract) over `GET /v1/logins`
 * and nothing else. Insights says what was USED; this says what is LEFT, so the two never show the same number.
 *
 * One total on top (each login that tells us counts the same), one bar for each type of plan, one row for each login. It reads once
 * when the page opens, and again after a person's press of "Check now": no timer, no new route, nothing stored. Nothing is added
 * across computers (the same account can be signed in on two of them), so another computer's Status is its own page.
 */
import { daemonSettingsHref, isOfNow, useAnswersSince } from '@ferretry/app';
import { ActionButton, readAgoWords, RouteLink, type StatusBurnView, StatusMakers } from '@ferretry/app/ui';
import {
  barsOf,
  barStarts,
  checkTogetherKind,
  firstRead,
  type LoginBurn,
  LoginBurnSchema,
  ultrasNeeded,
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

/** Reads one machine's logins. */
type LoginsRequest = (connection: DaemonConnection) => Promise<LoginList>;

/** The default read: this daemon's own `GET /v1/logins`. */
export const fetchLogins = async (client: UsageClient): Promise<LoginList> =>
  LoginListSchema.parse(await client.call('GET /v1/logins'));

/** The default read of how fast the weeks are spent: this daemon's own `GET /v1/logins/burn`. */
export const fetchBurn = async (client: UsageClient): Promise<LoginBurn> =>
  LoginBurnSchema.parse(await client.call('GET /v1/logins/burn'));

/** What the bars say for each maker, in the viewer's own hours and days (the daemon sends the climbs, not the bars). */
export function burnViews(burn: LoginBurn, now: number, zone?: string): ReadonlyMap<string, StatusBurnView> {
  const views = new Map<string, StatusBurnView>();
  for (const maker of burn.makers) {
    const { hours, days } = barsOf(maker.rises, now, zone);
    const claude = maker.kind === 'claude';
    // Nothing was read before `since`: those bars are drawn as not read, and the speed waits for 7 whole days that were read.
    const read = firstRead(maker.since, now, zone);
    const speed = ultrasNeeded(days, maker.held, read.day);
    const needed = speed === undefined ? undefined : Math.round(speed.needed * 10) / 10;
    const sinceWords =
      maker.since === undefined
        ? 'Counting starts with the next reading.'
        : `Counted since ${new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', ...(zone === undefined ? {} : { timeZone: zone }) }).format(maker.since)}. The speed comes after 7 days.`;
    const line =
      needed === undefined
        ? sinceWords
        : needed === 0 || maker.held <= 0
          ? undefined
          : claude
            ? `At this speed the week needs ${String(needed)} ${needed === 1 ? 'Ultra' : 'Ultras'}; you have ${String(Math.round(maker.held * 10) / 10)}.`
            : `At this speed the week needs ${String(needed)} ${needed === 1 ? 'week' : 'weeks'}; you have ${String(maker.held)}.`;
    // What a press or a hover on a bar says first: its hour or day, in the viewer's own zone.
    const starts = barStarts(now, zone);
    const words = (format: Intl.DateTimeFormatOptions) => (at: number) =>
      new Intl.DateTimeFormat('en-US', { ...format, ...(zone === undefined ? {} : { timeZone: zone }) })
        .format(at)
        .replace(/\u202f/gu, ' ');
    views.set(maker.kind, {
      hours,
      days,
      hourLabels: starts.hours.map(words({ weekday: 'short', hour: 'numeric' })),
      dayLabels: starts.days.map((at, index) =>
        index === starts.days.length - 1 ? 'Today' : words({ weekday: 'short', month: 'short', day: 'numeric' })(at),
      ),
      hourFrom: read.hour,
      dayFrom: read.day,
      unit: claude ? 'one Ultra week' : 'one week',
      unknown: maker.unknownSize,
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
  const [burn, setBurn] = useState<LoginBurn | undefined>(undefined);
  const [said, setSaid] = useState<ReactNode>(undefined);
  const daemonId = connection.daemonId;
  // biome-ignore lint/correctness/useExhaustiveDependencies: another computer starts the read over
  useEffect(() => {
    let live = true;
    setRead({ status: 'reading' });
    const leftAt = now().getTime();
    request(connection).then(
      list => live && setRead({ status: 'answered', list, leftAt }),
      () => live && setRead({ status: 'failed' }),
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

  // An app left open does not keep an old number: when the tab is shown again, or the computer comes back, what was read before that
  // moment is read again. The old list stays on screen meanwhile, with its time on it.
  const since = useAnswersSince(() => now().getTime());
  const answeredAt = read.status === 'answered' ? read.leftAt : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a read that is not of now is asked for once more
  useEffect(() => {
    if (answeredAt === undefined || isOfNow(answeredAt, since)) return;
    let live = true;
    const leftAt = now().getTime();
    request(connection).then(
      list => live && setRead({ status: 'answered', list, leftAt }),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [since, answeredAt]);

  // The words "Read 2 min ago" move on by themselves.
  const [tick, setTick] = useState(() => now().getTime());
  useEffect(() => {
    const every = setInterval(() => setTick(now().getTime()), 30_000);
    return () => clearInterval(every);
  }, [now]);

  const link = daemonSettingsHref(daemonId, 'logins', 'logins');
  const together = read.status === 'answered' ? quotaTogether(read.list.logins, now().getTime(), timeZone) : undefined;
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
      burn={burn === undefined ? undefined : burnViews(burn, now().getTime(), timeZone)}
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

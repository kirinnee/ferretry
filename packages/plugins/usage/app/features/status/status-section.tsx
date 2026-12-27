/**
 * STATUS: "what do I have left?" on this computer, from ONE pure function (`quotaTogether`, Logins' contract) over `GET /v1/logins`
 * and nothing else. Insights says what was USED; this says what is LEFT, so the two never show the same number.
 *
 * One total on top (each login that tells us counts the same), one bar for each type of plan, one row for each login. It reads once
 * when the page opens, and again after a person's press of "Check now": no timer, no new route, nothing stored. Nothing is added
 * across computers (the same account can be signed in on two of them), so another computer's Status is its own page.
 */
import { daemonSettingsHref, isOfNow, useAnswersSince } from '@ferretry/app';
import { ActionButton, readAgoWords, type StatusBurnView, StatusMakers } from '@ferretry/app/ui';
import {
  barsOf,
  checkTogetherKind,
  DOUBLE_QUOTA_ENDS,
  type LoginBurn,
  LoginBurnSchema,
  markIndexes,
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
    // The double quota is Claude's: only its bars carry the mark.
    const marks = maker.kind === 'claude' ? markIndexes(DOUBLE_QUOTA_ENDS, now, zone) : {};
    const claude = maker.kind === 'claude';
    const speed = ultrasNeeded({ days }, maker.held);
    const needed = speed === undefined ? undefined : Math.round(speed.needed * 10) / 10;
    // The page calls the OpenAI block by its account's name.
    views.set(maker.kind === 'codex' ? 'chatgpt' : maker.kind, {
      hours,
      days,
      unit: claude ? 'one Ultra week' : 'one week',
      unknown: maker.unknownSize,
      ...(needed === undefined || needed === 0 || maker.held <= 0
        ? {}
        : {
            line: claude
              ? `At this speed the week needs ${String(needed)} ${needed === 1 ? 'Ultra' : 'Ultras'}; you have ${String(Math.round(maker.held * 10) / 10)}.`
              : `At this speed the week needs ${String(needed)} ${needed === 1 ? 'week' : 'weeks'}; you have ${String(maker.held)}.`,
          }),
      ...(marks.hour === undefined ? {} : { hourMark: marks.hour }),
      ...(marks.day === undefined ? {} : { dayMark: marks.day }),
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
}

export function StatusSection({ connection, request, checkLogin, readBurn, now, timeZone }: StatusSectionProps) {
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
    }
    if (result.kind !== 'number') setSaid(result.words);
  }, [checkIds, checkLogin, connection, now, request, signedOut]);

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
  if (together.rows.length === 0) return <p className="m-0 text-meta text-muted">No logins yet. Add one in Logins.</p>;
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

/**
 * `home.today:spent`: "Spent today" on a computer's first page. A big figure, the week under it, and seven small bars.
 *
 * ONE read of the window: the daemon's own `sum by (day)` (one request per calendar month the week touches, almost always one),
 * counted in the viewer's own zone. Read again every five minutes, only while the page is on screen; a hidden page asks not at all.
 * When the computer comes back after a gap it reads at once if the read failed or is older than the gap, not at the next tick.
 */
import { HomeCard, staleAfterGap, useComputerBack, WeekBars } from '@ferretry/app';
import { useDocumentVisible } from '@ferretry/app/ui';
import { useEffect, useRef, useState } from 'react';
import type { AnalyticsResponse } from '../../contract/index.ts';
import { fetchAnalytics } from '../features/analytics/analytics-api.ts';
import { analyticsMonthGlobs, analyticsRangeDays } from '../features/analytics/analytics-overview.ts';
import { browserClock, daemonInsightsPath, type UsageClient, useDaemonConnection } from '../shell.ts';
import { type SpentWeek, spentWeek } from './spent-model.ts';

/** How often the figure is read again while the page stays on screen. */
export const SPENT_REFRESH_MS = 5 * 60 * 1000;
const WEEK = 7;
/** The insights index holds only ferrets that have ended (docs/insights-query.md): what still runs is not in the figure, and the card says so. */
export const FINISHED_ONLY = 'Finished ferrets only';

type Read =
  | { readonly kind: 'reading' }
  | { readonly kind: 'ready'; readonly week: SpentWeek }
  | { readonly kind: 'failed' };

/** The viewer's own zone, so "today" is the day they are living in. */
const viewerZone = (): string => new Intl.DateTimeFormat().resolvedOptions().timeZone;

/** One request per calendar month the seven days touch. */
export async function readSpentWeek(client: UsageClient, now: Date, zone: string): Promise<SpentWeek> {
  const days = analyticsRangeDays(WEEK, now, zone);
  const answers: AnalyticsResponse[] = await Promise.all(
    analyticsMonthGlobs(days).map(glob => fetchAnalytics(client, `sum by (day) {day=${JSON.stringify(glob)}}`, zone)),
  );
  return spentWeek(answers, days);
}

export function SpentTodayPanel({
  client,
  now = browserClock.now,
  refreshMs = SPENT_REFRESH_MS,
}: {
  readonly client: UsageClient;
  readonly now?: () => Date;
  readonly refreshMs?: number;
}) {
  const connection = useDaemonConnection();
  const visible = useDocumentVisible();
  const [read, setRead] = useState<Read>({ kind: 'reading' });
  /** When the last read that answered did, and how to read again: the computer coming back asks for it. */
  const lastOkAt = useRef<number | undefined>(undefined);
  const readAgain = useRef<() => void>(() => undefined);
  useComputerBack(downSince => {
    if (staleAfterGap(lastOkAt.current, downSince)) readAgain.current();
  });
  useEffect(() => {
    if (!visible) return undefined;
    let cancelled = false;
    const load = async (): Promise<void> => {
      try {
        const week = await readSpentWeek(client, now(), viewerZone());
        lastOkAt.current = Date.now();
        if (!cancelled) setRead({ kind: 'ready', week });
      } catch {
        // A failed read keeps the last good figure; with none, it says "not available" and never $0.
        if (!cancelled) setRead(held => (held.kind === 'ready' ? held : { kind: 'failed' }));
      }
    };
    readAgain.current = () => void load();
    void load();
    // biome-ignore lint/suspicious/useIterableCallbackReturn: `browserClock.every` is a repeating timer, not `Array.prototype.every`
    const stop = browserClock.every(() => void load(), refreshMs);
    return () => {
      cancelled = true;
      readAgain.current = () => undefined;
      stop();
    };
  }, [client, now, refreshMs, visible]);
  const week = read.kind === 'ready' ? read.week : undefined;
  const figure = week?.figure ?? null;
  const note =
    read.kind === 'reading'
      ? 'Reading…'
      : figure === null
        ? ['not available', week?.weekWords].filter(part => part !== null && part !== undefined).join(' · ')
        : (week?.weekWords ?? '');
  return (
    <HomeCard title="Spent today" link={{ label: 'Insights', to: daemonInsightsPath(connection.daemonId) }}>
      <div className="fy-spend">
        <div>
          <div className="fy-spend__figure">{figure ?? '—'}</div>
          {week === undefined ? null : (
            <p className="fy-hm__note" data-spent-scope="">
              {week.figureAtLeast ? `At least. ${FINISHED_ONLY}` : FINISHED_ONLY}
            </p>
          )}
          <p className="fy-hm__note">{note}</p>
        </div>
        {week === undefined ? null : (
          <WeekBars
            days={week.days.map(day => ({ key: day.key, letter: day.letter, value: day.value, words: day.words }))}
          />
        )}
      </div>
    </HomeCard>
  );
}

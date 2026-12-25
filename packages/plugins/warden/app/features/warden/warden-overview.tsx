/**
 * The Warden page body: what it did (stats, per-day chart), what it is doing (investigations, watching)
 * and a one-line way into the Warden's notifications in the Inbox.
 *
 * RENDER-ONLY. The daemon-bound host (`warden-overview-surface.tsx`) owns the reads, the sweep and the
 * leave requests; this draws what it is handed, so a test or a screenshot can drive every state. The
 * numbers and rows come from the models beside it.
 *
 * The page is quiet by design: stats first, then flat one-line lists — no card per row.
 */

import { Loading, Spinner } from '@ferretry/app/ui';
import type { WardenAgendaView, WardenLeaveDuration, WardenStatusView } from '../../wire.ts';
import { AlertTriangle, RefreshCw, ShieldCheck, SlidersHorizontal } from 'lucide-react';

import type { WardenReadState } from '../../hooks/use-warden-poll.ts';
import { readView } from '../../hooks/use-warden-poll.ts';
import { cn } from '../../ui.ts';
import { useScreenHref } from '@ferretry/app';
import type { FerretView } from '../../lib/callsign.ts';
import { INSIGHTS_COLUMN_CLASS } from '../../lib/layout.ts';
import type { DaemonConnection } from '../../lib/machine.ts';
import { Badge } from '../../ui.ts';
import { RouteLink } from '../../ui.ts';
import { RecentTriggers } from './warden-trigger-rows.tsx';
import { WardenChipBadge } from './warden-chips.tsx';
import {
  accountChip,
  type WardenReportTarget,
  wardenHowItWorks,
  wardenInboxLine,
  wardenStatusLine,
  watchingRows,
} from './warden-overview-model.ts';
import { LoadWaitLine } from './warden-load-wait.tsx';
import { OpenNotices } from './warden-open-notices.tsx';
import { InvestigationList, WatchingList } from './warden-rows.tsx';
import { WardenStatsPanel } from './warden-stats.tsx';
import type { ReactNode } from 'react';

export { WardenChipBadge };

/** A short-lived answer to something the owner just did: a sweep, a leave request. */
export interface WardenNotice {
  readonly tone: 'ok' | 'err';
  readonly text: string;
}

export interface WardenOverviewProps {
  readonly commandRefusals?: ReactNode;
  readonly connection: DaemonConnection;
  /** The daemon's name, when the page shows more than one to choose from: it heads the section and its errors. */
  readonly machineName?: string;
  readonly status: WardenReadState<WardenStatusView>;
  readonly attention: WardenReadState<WardenAgendaView>;
  /** This daemon's ferrets, for names; `null` while not read yet. */
  readonly ferrets?: readonly FerretView[] | null;
  readonly now: number;
  readonly sweeping?: boolean;
  readonly notice?: WardenNotice | null;
  /** Settings › Warden for this daemon. */
  readonly settingsHref: string;
  readonly onNavigate?: (to: string) => void;
  readonly onSweep: () => void;
  /** Leave a flagged or cleared ferret alone for longer. Absent: the control is not offered. */
  readonly onLeave?: (ferret: string, duration: WardenLeaveDuration) => void;
  /** Sessions whose leave request is in flight. */
  readonly leaving?: ReadonlySet<string>;
  readonly onOpenReport: (target: WardenReportTarget) => void;
}

export function WardenOverview({
  commandRefusals,
  connection,
  machineName,
  status,
  attention: agenda,
  ferrets = null,
  now,
  sweeping = false,
  notice = null,
  settingsHref,
  onNavigate,
  onSweep,
  onLeave,
  leaving = new Set<string>(),
  onOpenReport,
}: WardenOverviewProps) {
  const statusView = readView(status);
  const byFerret = new Map((ferrets ?? []).map(ferret => [ferret.config.id, ferret]));
  const watching = statusView === undefined ? [] : watchingRows(statusView, readView(agenda), now);
  const list = { connection, ferrets: byFerret, now, onNavigate };

  return (
    <div
      className={`${INSIGHTS_COLUMN_CLASS} flex min-w-0 flex-col gap-md pb-8 pt-3 sm:pt-4`}
      data-daemon={connection.daemonId}
      {...(machineName === undefined ? {} : { role: 'region', 'aria-label': `Warden on ${machineName}` })}
    >
      <header className="flex min-w-0 flex-col gap-sm">
        <div className="flex flex-wrap items-center justify-between gap-x-md gap-y-sm">
          <h2 className="m-0 flex items-center gap-sm text-title font-semibold leading-tight text-fg">
            <ShieldCheck size={18} className="text-accent" aria-hidden="true" />
            Warden
            {machineName !== undefined && (
              <>
                {' '}
                <span className="text-faint" aria-hidden="true">
                  ·
                </span>{' '}
                <span className="min-w-0 truncate" data-warden-machine="">
                  {machineName}
                </span>
              </>
            )}
          </h2>
          <div className="flex flex-wrap gap-sm">
            <button
              type="button"
              className="kt-btn kt-btn--sm min-h-[44px] sm:min-h-0"
              disabled={sweeping || statusView?.config.enabled === false}
              onClick={onSweep}
            >
              {sweeping ? <Spinner size={14} wait /> : <RefreshCw size={14} aria-hidden="true" />}
              {sweeping ? 'Sweeping…' : 'Sweep now'}
            </button>
            <RouteLink
              to={settingsHref}
              {...(onNavigate === undefined ? {} : { onNavigate })}
              className="kt-btn kt-btn--sm min-h-[44px] no-underline sm:min-h-0"
            >
              <SlidersHorizontal size={14} aria-hidden="true" />
              Settings
            </RouteLink>
          </div>
        </div>
        <StatusSummary status={status} now={now} machineName={machineName} />
        {notice !== null && (
          <p
            role={notice.tone === 'err' ? 'alert' : 'status'}
            className={cn('m-0 text-meta leading-base', notice.tone === 'err' ? 'text-err' : 'text-muted')}
          >
            {notice.text}
          </p>
        )}
        <InboxLine connection={connection} attention={agenda} status={status} onNavigate={onNavigate} />
        <LoadWaitLine wait={statusView?.loadWait} />
        <OpenNotices notices={statusView?.notices} />
      </header>

      {statusView !== undefined && (
        <>
          <WardenStatsPanel status={statusView} now={now} />
          {commandRefusals}
          <RecentTriggers
            connection={connection}
            status={statusView}
            ferrets={byFerret}
            now={now}
            onNavigate={onNavigate}
            onOpenReport={onOpenReport}
          />
          <InvestigationList {...list} status={statusView} onOpenReport={onOpenReport} />
          <WatchingList {...list} rows={watching} onLeave={onLeave} leaving={leaving} />
          <AccountSummary status={statusView} settingsHref={settingsHref} onNavigate={onNavigate} />
          <details className="text-meta text-muted">
            <summary className="min-h-[44px] cursor-pointer sm:min-h-0">How the Warden works</summary>
            <p className="m-0 mt-xs leading-base text-faint">{wardenHowItWorks(statusView.config.layers)}</p>
          </details>
        </>
      )}
    </div>
  );
}

function StatusSummary({
  status,
  now,
  machineName,
}: {
  readonly status: WardenReadState<WardenStatusView>;
  readonly now: number;
  readonly machineName: string | undefined;
}) {
  if (status.status === 'loading') return <Loading kind="page" label="Reading the Warden’s status…" />;
  if (status.status === 'error')
    return (
      <div role="alert" className="rounded-control border border-err-border bg-err-bg px-cell-x py-row-y">
        <p className="m-0 text-row font-semibold text-err">
          Warden status unavailable{machineName === undefined ? '' : ` on ${machineName}`}
        </p>
        <p className="m-0 mt-xs text-meta leading-base text-muted">
          {status.reason}. This is unknown, not an all-clear.
        </p>
      </div>
    );
  const line = wardenStatusLine(status.view, now);
  return (
    <div className="flex min-w-0 flex-col gap-xs">
      <p role="status" className="m-0 flex flex-wrap items-center gap-x-sm gap-y-xs text-ui leading-base text-fg">
        <span>
          <b className="font-semibold">{line.lead}</b> <span className="text-muted">{line.parts.join(' · ')}</span>
        </span>
        {line.warning !== undefined && (
          // Wraps rather than clipping: the warning is a sentence, and its end is the part that matters.
          <Badge tone="warn" data-warden-warning className="max-w-full !whitespace-normal [overflow-wrap:anywhere]">
            <AlertTriangle size={11} aria-hidden="true" className="shrink-0" />
            {line.warning}
          </Badge>
        )}
      </p>
      {status.status === 'stale' && (
        <p role="alert" className="m-0 text-meta leading-base text-warn">
          Could not refresh the status ({status.reason}); this is the last good read.
        </p>
      )}
    </div>
  );
}

/** One quiet line into the Inbox, where the Warden's asks now live. */
function InboxLine({
  connection,
  attention: agenda,
  status,
  onNavigate,
}: {
  readonly connection: DaemonConnection;
  readonly attention: WardenReadState<WardenAgendaView>;
  readonly status: WardenReadState<WardenStatusView>;
  readonly onNavigate: ((to: string) => void) | undefined;
}) {
  const line = wardenInboxLine(agenda, status);
  // The Agenda is a screen of its own plugin, addressed by the shell; with none installed the line is plain text.
  const to = useScreenHref()(connection.daemonId, 'agenda', 'agenda');
  if (line.kind === 'hidden') return null;
  if (line.kind === 'warning')
    return (
      <p role="status" className="m-0 text-meta leading-base text-warn" data-warden-inbox="warning">
        {line.text}
      </p>
    );
  if (line.kind === 'none')
    return (
      <p className="m-0 text-meta leading-base text-muted" data-warden-inbox="none">
        {line.text}
      </p>
    );
  return (
    <p className="m-0 text-meta leading-base" data-warden-inbox="link">
      {to === undefined ? (
        // No Agenda to open: the count stands alone, never "in Inbox" for an Inbox that is not there.
        <span className="font-semibold">{line.text.replace(/ in Inbox$/u, '')}</span>
      ) : (
        <RouteLink
          to={to}
          {...(onNavigate === undefined ? {} : { onNavigate })}
          className="inline-flex !min-h-8 !min-w-0 items-center font-semibold text-accent no-underline sm:!min-h-0"
        >
          {line.text} ›
        </RouteLink>
      )}
      {line.stale && (
        // The last good count, never an all-clear: the owner may have been told about more since.
        <span role="status" className="ml-sm text-warn">
          Couldn’t refresh; this is the last count.
        </span>
      )}
    </p>
  );
}

function AccountSummary({
  status,
  settingsHref,
  onNavigate,
}: {
  readonly status: WardenStatusView;
  readonly settingsHref: string;
  readonly onNavigate: ((to: string) => void) | undefined;
}) {
  const accounts = status.failover?.accounts ?? [];
  const inUse = status.failover?.lastSelection?.agent;
  return (
    <p className="m-0 flex flex-wrap items-center gap-xs text-meta text-muted">
      Warden accounts:
      {accounts.length === 0 ? (
        <span className="text-faint">none reported</span>
      ) : (
        accounts.map(account => <WardenChipBadge key={account.agent} chip={accountChip(account, inUse)} />)
      )}
      <RouteLink
        to={settingsHref}
        {...(onNavigate === undefined ? {} : { onNavigate })}
        className="inline-flex min-h-[44px] items-center font-semibold text-accent no-underline sm:min-h-0"
      >
        Edit in Settings ›
      </RouteLink>
    </p>
  );
}

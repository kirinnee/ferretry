/**
 * The pack-health "checks" strip on the ferrets dashboard — quiet by default.
 *
 * Restyled to the Warden page's vocabulary: the triage actually in effect, how many ferrets need the owner, and plain
 * chips instead of raw flag codes.
 *
 * IT DOES NOT POLL. Fetching lives in `useWardenStatus`, keyed by daemon, which discards a response
 * that arrives after the reader switched daemon. This component renders the status it is handed.
 *
 * SELF-HIDING. A daemon too old to serve `/v1/warden/status` must not put an error on the reader's
 * dashboard: no status means no strip. Rendering `null` IS the design, not a missing loading state.
 *
 * NO ALL-CLEAR WITHOUT A SWEEP. A daemon that has not swept yet has no evidence, and says so.
 */

import type { WardenStatusView } from '../../wire.ts';
import { ShieldAlert, ShieldCheck } from 'lucide-react';
import { cn } from '../../ui.ts';
import { relativeTime } from '@ferretry/app';
import {
  wardenAccountLabel,
  wardenAccountTitle,
  wardenFlagDigest,
  wardenExhaustionLabel,
  wardenNeedsLabel,
  wardenNeedsYouCount,
  wardenOpenNoticesLine,
  wardenWaitingNotices,
  wardenSelfWatchLine,
  wardenTriageLabel,
} from './warden-status-model.ts';

export interface WardenStripProps {
  /** `null` means "not known" — a failed read. */
  readonly status: WardenStatusView | null;
  readonly now?: number;
}

/** The `·` separators are decoration and must never be announced. */
function Dot() {
  return (
    <span aria-hidden="true" className="text-faint">
      ·
    </span>
  );
}

export function WardenStrip({ status, now = Date.now() }: WardenStripProps) {
  if (status === null) return null;

  const digest = wardenFlagDigest(status.flags);
  const reporting = status.lastSweepAt !== undefined;
  const openNotice = wardenOpenNoticesLine(status);
  // A machine notice that wants the owner (free the disk) is a need too, so the strip never says "nobody needs you" beside one.
  const needs = wardenNeedsYouCount(status) + wardenWaitingNotices(status).length;
  // The owner's view always carries the list (a ferret's, which has `wardenRunning`, never does): none means it was NOT read,
  // and an unread list is never an all-clear.
  const unread = status.wardenRunning === undefined && status.notices === undefined;
  const healthy = reporting && needs === 0 && !unread;
  const exhaustion = wardenExhaustionLabel(status.failover);
  const accounts = status.failover?.accounts ?? [];
  const selfWatch = wardenSelfWatchLine(status);

  return (
    <div className="mb-4 flex min-w-0 max-w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border-strong bg-surface-2 px-3 py-2 text-meta">
      <span className="inline-flex items-center gap-1.5 font-medium text-fg-soft">
        {healthy && selfWatch?.alarming !== true ? (
          <ShieldCheck size={14} className="text-ok" aria-hidden="true" />
        ) : (
          <ShieldAlert size={14} className="text-warn" aria-hidden="true" />
        )}
        Ferret checks
      </span>
      <Dot />
      <span className="text-muted">{wardenTriageLabel(status)}</span>
      <Dot />
      <span className="text-muted">
        {reporting ? `swept ${relativeTime(status.lastSweepAt, now)}` : 'not swept yet'}
      </span>
      <Dot />
      <span className={cn(healthy ? 'text-ok' : 'font-medium text-warn')}>
        {unread ? 'couldn’t read notices' : wardenNeedsLabel(status, needs, reporting)}
      </span>
      {!digest.clean && (
        <>
          <Dot />
          <span className="min-w-0 max-w-full break-words text-muted" title={digest.detail}>
            {digest.summary}
          </span>
        </>
      )}
      {(status.liveWarden !== undefined || status.wardenRunning === true) && (
        <>
          <Dot />
          <span className="text-muted">investigating</span>
        </>
      )}
      {accounts.length > 0 && (
        <>
          <Dot />
          <ul className="inline-flex flex-wrap items-center gap-1" aria-label="Warden AI logins">
            {accounts.map(account => (
              <li
                key={account.agent}
                title={wardenAccountTitle(account)}
                className={cn(
                  'rounded-control px-1.5 py-0.5',
                  account.eligible ? 'bg-ok-bg text-ok' : 'bg-warn-bg text-warn',
                )}
              >
                {wardenAccountLabel(account)}
                {account.agent === status.failover?.lastSelection?.agent ? ' · in use' : ''}
              </li>
            ))}
          </ul>
        </>
      )}
      {exhaustion !== undefined && <span className="font-medium text-warn">{exhaustion}</span>}
      {openNotice !== undefined && (
        <span
          role="status"
          data-testid="warden-open-notice"
          className="min-w-0 max-w-full basis-full break-words font-medium text-warn"
        >
          {openNotice}
        </span>
      )}
      {selfWatch !== undefined && (
        <span
          role="status"
          data-testid="warden-self-watch"
          className={cn(
            'min-w-0 max-w-full basis-full break-words',
            selfWatch.alarming ? 'font-medium text-warn' : 'text-muted',
          )}
        >
          {selfWatch.sentence}
        </span>
      )}
    </div>
  );
}

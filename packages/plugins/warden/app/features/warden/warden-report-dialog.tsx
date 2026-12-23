/** The complete evidence behind one concise Warden verdict. */

import { Loading } from '@ferretry/app/ui';
import { Gavel, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Markdown } from '@ferretry/app';
import type { DaemonConnection } from '../../lib/machine.ts';
import { useDialogFocus } from '../../ui.ts';
/** The verdict a report belongs to: when, on whom, what it came to, and where its text is. */
export interface WardenVerdictView {
  readonly at: string;
  readonly target?: string;
  readonly name?: string;
  readonly verdict: string;
  readonly reason?: string;
  readonly reportPath: string;
}

export interface WardenReportDialogRequest {
  readonly connection: DaemonConnection;
  readonly verdict: WardenVerdictView;
  /** What Jev did before this investigation, as its line, when the opener knows it. */
  readonly jev?: string;
}

export type WardenReportReader = (connection: DaemonConnection, reportPath: string) => Promise<string>;

export function WardenReportDialog({
  request,
  read,
  onClose,
}: {
  readonly request: WardenReportDialogRequest | null;
  readonly read: WardenReportReader;
  readonly onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  const { onKeyDown } = useDialogFocus(request !== null, dialogRef, onClose);
  const [body, setBody] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    if (request === null) return;
    let cancelled = false;
    setBody(null);
    setUnavailable(false);
    void read(request.connection, request.verdict.reportPath)
      .then(next => {
        if (!cancelled) setBody(next);
      })
      .catch(() => {
        if (!cancelled) setUnavailable(true);
      });
    return () => {
      cancelled = true;
    };
  }, [read, request]);

  if (request === null) return null;
  const title = request.verdict.reportPath.split('/').at(-1) ?? 'Warden report';

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end bg-scrim p-2 sm:items-center sm:justify-center"
      role="presentation"
    >
      <button type="button" aria-label="Close Warden report" className="absolute inset-0" onClick={onClose} />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="kt-panel relative flex max-h-[min(86dvh,760px)] w-full max-w-3xl flex-col overflow-hidden p-0 shadow-popover focus:outline-none"
      >
        <header className="flex min-w-0 items-center gap-sm border-b border-border-soft px-cell-x py-2">
          <Gavel size={15} className="shrink-0 text-faint" aria-hidden="true" />
          <h2 id={titleId} className="mono min-w-0 flex-1 truncate text-ui font-medium text-fg">
            {title}
          </h2>
          <button
            type="button"
            aria-label="Close Warden report"
            className="kt-btn h-9 w-9 shrink-0 p-0"
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </header>
        {request.jev !== undefined && (
          <p
            className="m-0 border-b border-border-soft px-cell-x py-xs text-meta leading-base text-muted"
            data-warden-jev
          >
            {request.jev}
          </p>
        )}
        <div className="min-h-0 overflow-auto px-cell-x py-3 text-ui leading-base">
          {body === null && !unavailable && <Loading compact kind="page" label="Loading report evidence…" />}
          {unavailable && (
            <section className="rounded-panel border border-warn-border bg-warn-bg p-panel text-warn" role="alert">
              <h3 className="m-0 text-ui font-semibold">Report evidence unavailable</h3>
              <p className="mb-0 mt-1 text-cell">
                Ferretry could not read this report. It is not being treated as an empty or healthy verdict.
              </p>
            </section>
          )}
          {body !== null && <Markdown text={body} />}
        </div>
      </div>
    </div>
  );
}

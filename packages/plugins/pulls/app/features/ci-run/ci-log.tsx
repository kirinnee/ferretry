/**
 * A job's log, on demand (P4): "Show log" reads it once, then draws its steps in a monospace viewer. The step the job
 * failed in is open; the others are shut. Lines are numbered inside each step, a copy button takes a step's text, and a
 * long line scrolls sideways inside its own box so a phone's page never does. The text is drawn as text, never as markup.
 */
import { browserClipboardWriter, CopyButton, ExternalLink, Loading } from '@ferretry/app/ui';
import { ChevronRight } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { CiJobLog, CiLogStep } from '../../../contract/job-log.ts';
import { type CiClient, type CiFailure, type CiScope, failureOf, fetchJobLog } from './ci-api.ts';

type Load =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly log: CiJobLog }
  | { readonly kind: 'failed'; readonly failure: CiFailure };

/** The failed steps first, then the others in the order they ran. */
const failedFirst = (steps: readonly CiLogStep[]): readonly CiLogStep[] => [
  ...steps.filter(step => step.failed),
  ...steps.filter(step => !step.failed),
];

function LogStep({ step, jobName }: { readonly step: CiLogStep; readonly jobName: string }) {
  const [open, setOpen] = useState(step.failed);
  const lines = useMemo(() => (open ? step.text.split('\n') : []), [open, step.text]);
  const width = String(lines.length).length;
  return (
    <section data-ci-log-step={step.number ?? step.name} data-ci-log-failed={step.failed ? 'true' : undefined}>
      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(previous => !previous)}
          className="flex min-h-control min-w-0 flex-1 items-center gap-1.5 bg-transparent py-1 text-left"
        >
          <ChevronRight
            aria-hidden="true"
            size={14}
            className={`shrink-0 text-muted transition-transform motion-reduce:transition-none ${open ? 'rotate-90' : ''}`}
          />
          <span
            className={`min-w-0 text-cell [overflow-wrap:anywhere] ${step.failed ? 'font-medium text-err' : 'text-fg'}`}
          >
            {step.name}
          </span>
          {step.failed && <span className="shrink-0 text-meta text-err">failed</span>}
        </button>
        <CopyButton
          text={step.text}
          label={`Copy the log of ${step.name} in ${jobName}`}
          write={browserClipboardWriter()}
        />
      </div>
      {open && (
        <pre className="mono m-0 max-h-[60vh] overflow-auto rounded-control border border-border-soft bg-sunken p-1 text-meta leading-snug">
          {lines.map((line, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a log line has no id; the list never reorders
            <span key={index} className="flex" data-ci-log-line={index + 1}>
              <span
                aria-hidden="true"
                className="shrink-0 select-none pr-2 text-right text-faint"
                style={{ minWidth: `${width + 1}ch` }}
              >
                {index + 1}
              </span>
              <span
                className={`whitespace-pre ${line.startsWith('##[error]') ? 'text-err' : line.startsWith('##[warning]') ? 'text-warn' : ''}`}
              >
                {line}
              </span>
            </span>
          ))}
        </pre>
      )}
    </section>
  );
}

export interface JobLogProps {
  readonly client: CiClient;
  readonly scope: CiScope;
  readonly jobId: number;
  readonly jobName: string;
  /** The job's own page on GitHub, when the viewer should link it (the job header already does). */
  readonly githubUrl?: string | undefined;
}

export function JobLogView({ client, scope, jobId, jobName, githubUrl }: JobLogProps) {
  const [load, setLoad] = useState<Load>({ kind: 'idle' });
  const [round, setRound] = useState(0);
  // The page's own client and scope stay put; only a press (`round`) or another job re-reads.
  const reading = useRef({ client, scope });
  reading.current = { client, scope };
  useEffect(() => {
    if (round === 0) return undefined;
    const abort = new AbortController();
    setLoad({ kind: 'loading' });
    fetchJobLog(reading.current.client, reading.current.scope, jobId, abort.signal).then(
      log => {
        if (!abort.signal.aborted) setLoad({ kind: 'ready', log });
      },
      (cause: unknown) => {
        if (!abort.signal.aborted) setLoad({ kind: 'failed', failure: failureOf(cause) });
      },
    );
    return () => abort.abort();
  }, [round, jobId]);
  return (
    <div className="grid gap-1 pt-1" data-ci-log={jobId}>
      <div className="flex flex-wrap items-center gap-x-sm gap-y-1">
        {load.kind === 'idle' && (
          <button type="button" className="kt-btn kt-btn--sm" onClick={() => setRound(1)}>
            Show log<span className="sr-only"> for {jobName}</span>
          </button>
        )}
        {githubUrl !== undefined && (
          <ExternalLink href={githubUrl} className="text-meta text-accent underline-offset-2 hover:underline">
            Open<span className="sr-only"> {jobName}</span> on GitHub
          </ExternalLink>
        )}
      </div>
      {load.kind === 'loading' && <Loading kind="bar" label="Reading the log…" />}
      {load.kind === 'failed' && (
        <p className="m-0 text-meta text-warn" role="alert" data-ci-log-failed-read="">
          Could not read the log: {load.failure.message}{' '}
          <button
            type="button"
            className="text-accent underline-offset-2 hover:underline"
            onClick={() => setRound(previous => previous + 1)}
          >
            Try again
          </button>
        </p>
      )}
      {load.kind === 'ready' && (
        <div className="grid gap-0.5" data-ci-log-ready="">
          {load.log.truncated && (
            <p className="m-0 text-meta text-muted">
              The log is long, so only its end is shown. The start is on GitHub.
            </p>
          )}
          {load.log.steps.length === 0 && <p className="m-0 text-meta text-muted">The log is empty.</p>}
          {failedFirst(load.log.steps).map(step => (
            <LogStep key={`${step.number ?? 'x'}-${step.name}`} step={step} jobName={jobName} />
          ))}
        </div>
      )}
    </div>
  );
}

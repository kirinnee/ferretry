/**
 * A job's log, on demand (P4): "Show log" reads it once, then draws its steps in a monospace viewer. The step the job
 * failed in is open; the others are shut. Lines are numbered inside each step, a copy button takes a step's text, and a
 * long line scrolls sideways inside its own box so a phone's page never does. The text is drawn as text, never as markup.
 */
import { browserClipboardWriter, CopyButton, ExternalLink, Loading } from '@ferretry/app/ui';
import { ChevronRight } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type UIEvent } from 'react';
import type { CiJobLog, CiLogStep } from '../../../contract/job-log.ts';
import { type PullsClient, pullsApi, repoParams } from '../../lib/client.ts';
import { type CiFailure, type CiScope, failureOf } from './ci-api.ts';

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

/** Every row is this tall, so which rows are on screen is arithmetic: only those (and a few more) are ever mounted. */
const ROW_REM = 1.25;
const OVERSCAN = 20;
/** Used until the box has a measured height (and where nothing is measured at all). */
const FALLBACK_ROWS = 40;
const BOX_MAX = '60vh';
/**
 * One page is this many lines. A browser clamps how tall one element may be (about 17 to 33 million pixels), so a single
 * spacer for a log of millions of lines would put its last rows out of reach; a page's own spacer (20,000 rows is under
 * half a million pixels at any text size) never gets near that, and the pages are stepped with buttons.
 */
const LOG_PAGE_LINES = 20_000;

const readRem = (): number =>
  (typeof document === 'undefined' ? 16 : Number.parseFloat(getComputedStyle(document.documentElement).fontSize)) || 16;

/**
 * One page of a step's lines inside a scrolling box that mounts only the rows near the viewport. `first` is the number of
 * the page's first line less one (line numbers run through the whole step); `endAsk` is set while the person asked for
 * the end, which scrolls to the page's last row.
 */
function LogPage({
  lines,
  first: offset,
  total,
  label,
  endAsk,
}: {
  readonly lines: readonly string[];
  readonly first: number;
  readonly total: number;
  readonly label: string;
  readonly endAsk: number | null;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const [rows, setRows] = useState(FALLBACK_ROWS);
  const [rem] = useState(readRem);
  const rowPx = ROW_REM * rem;
  const width = String(total).length;
  useEffect(() => {
    const element = box.current;
    if (element === null) return;
    const measured = Math.ceil(element.clientHeight / rowPx);
    if (measured > 0) setRows(measured);
  }, [rowPx]);
  useEffect(() => {
    const element = box.current;
    if (endAsk === null || element === null) return;
    // The last row by arithmetic, not by reading the browser back: the box may not be laid out (or may clamp).
    const end = Math.max(0, (lines.length - rows) * rowPx);
    element.scrollTop = end;
    setTop(end);
  }, [endAsk, lines.length, rows, rowPx]);
  const start = Math.max(0, Math.floor(top / rowPx) - OVERSCAN);
  const stop = Math.min(lines.length, start + rows + OVERSCAN * 2);
  const onScroll = (event: UIEvent<HTMLDivElement>): void => setTop(event.currentTarget.scrollTop);
  return (
    <section
      ref={box}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region has to take the keyboard to be scrolled by it
      tabIndex={0}
      aria-label={label}
      onScroll={onScroll}
      style={{ maxHeight: BOX_MAX }}
      className="mono overflow-auto rounded-control border border-border-soft bg-sunken p-1 text-meta"
    >
      <div style={{ height: `${lines.length * ROW_REM}rem`, position: 'relative' }}>
        <div style={{ position: 'absolute', top: `${start * ROW_REM}rem`, left: 0, right: 0 }}>
          {lines.slice(start, stop).map((line, at) => {
            const index = offset + start + at;
            return (
              <div
                key={index}
                className="flex"
                style={{ height: `${ROW_REM}rem`, lineHeight: `${ROW_REM}rem` }}
                data-ci-log-line={index + 1}
              >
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
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

const linkButton = 'justify-self-start text-meta text-accent underline-offset-2 hover:underline disabled:text-faint';

/** A step's lines, a page at a time (Previous, Next, Go to the end) when there are more than a page of them. */
function LogLines({ lines, label }: { readonly lines: readonly string[]; readonly label: string }) {
  const pages = Math.max(1, Math.ceil(lines.length / LOG_PAGE_LINES));
  const [page, setPage] = useState(0);
  const [endAsk, setEndAsk] = useState<number | null>(null);
  const current = Math.min(page, pages - 1);
  const first = current * LOG_PAGE_LINES;
  const shown = lines.slice(first, first + LOG_PAGE_LINES);
  const step = (to: number): void => {
    setPage(to);
    setEndAsk(null);
  };
  return (
    <div className="grid gap-0.5">
      <LogPage key={current} lines={shown} first={first} total={lines.length} label={label} endAsk={endAsk} />
      <div
        className="flex flex-wrap items-center gap-x-sm gap-y-0.5 text-meta"
        data-ci-log-pager={pages > 1 ? '' : undefined}
      >
        {pages > 1 && (
          <>
            <button type="button" className={linkButton} disabled={current === 0} onClick={() => step(current - 1)}>
              Previous page
            </button>
            <span className="text-muted" data-ci-log-range="">
              Lines {first + 1}–{first + shown.length} of {lines.length}
            </span>
            <button
              type="button"
              className={linkButton}
              disabled={current === pages - 1}
              onClick={() => step(current + 1)}
            >
              Next page
            </button>
          </>
        )}
        {lines.length > FALLBACK_ROWS && (
          <button
            type="button"
            className={linkButton}
            onClick={() => {
              setPage(pages - 1);
              setEndAsk(previous => (previous ?? 0) + 1);
            }}
          >
            Go to the end ({lines.length} lines)
          </button>
        )}
      </div>
    </div>
  );
}

function LogStep({ step, jobName }: { readonly step: CiLogStep; readonly jobName: string }) {
  const [open, setOpen] = useState(step.failed);
  const lines = useMemo(() => (open ? step.text.split('\n') : []), [open, step.text]);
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
      {open && <LogLines lines={lines} label={`Log of ${step.name} in ${jobName}`} />}
    </section>
  );
}

/** What the person is told when the log is not whole: the front was cut, or the end was never read. */
function cutNote(log: CiJobLog): string | undefined {
  const mib = (bytes: number): string => (bytes / (1024 * 1024)).toFixed(0);
  if (log.endMissing)
    return `The log is too large to read to its end, so this is the last part of the first ${mib(log.totalBytes)} MiB we could read. Its real end, and any failure there, is on GitHub.`;
  if (log.truncated) return 'The log is long, so only its end is shown. The start is on GitHub.';
  return undefined;
}

export interface JobLogProps {
  readonly client: PullsClient;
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
    pullsApi(reading.current.client)
      .jobLog({ params: { ...repoParams(reading.current.scope), jobId: String(jobId) }, signal: abort.signal })
      .then(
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
      {load.kind === 'loading' && <Loading compact kind="panel" label="Reading the log…" />}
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
          {cutNote(load.log) !== undefined && (
            <p className="m-0 text-meta text-muted" data-ci-log-cut={load.log.endMissing ? 'end' : 'start'}>
              {cutNote(load.log)}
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

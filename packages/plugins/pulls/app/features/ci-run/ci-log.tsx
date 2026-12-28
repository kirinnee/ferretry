/**
 * A job's log: read when the job is opened, its steps in a monospace viewer, THE END FIRST (that is where a job says what went wrong). The
 * step the job failed in is open; with none, the last one is. Search runs over the whole log and opens the step a line is in. Lines are
 * numbered inside each step, a button copies a step or all of it, and a long line scrolls sideways inside its own box so a phone's page
 * never does. The text is drawn as text, never as markup, and only the rows near the viewport are ever in the page.
 */
import { browserClipboardWriter, CopyButton, Loading } from '@ferretry/app/ui';
import { ChevronDown, ChevronRight, ChevronUp } from 'lucide-react';
import { type KeyboardEvent, useDeferredValue, useEffect, useMemo, useRef, useState, type UIEvent } from 'react';
import type { CiJobLog, CiLogStep } from '../../../contract/job-log.ts';
import { type PullsClient, pullsApi, repoParams } from '../../lib/client.ts';
import { type CiFailure, type CiScope, failureOf } from './ci-api.ts';
import { cutAt, searchLog } from './log-search.ts';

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
 * the page's first line less one (line numbers run through the whole step); `goal` is where to stand: the page's last
 * row, or the line a search found.
 */
/** Where a step's lines stand: at the end, or at one line. `ask` moves when it is asked for again. */
interface LogGoal {
  readonly line: number | 'end';
  readonly ask: number;
}

function LogPage({
  lines,
  first: offset,
  total,
  label,
  goal,
  here,
  words,
}: {
  readonly lines: readonly string[];
  readonly first: number;
  readonly total: number;
  readonly label: string;
  readonly goal: LogGoal | null;
  /** The line the search stands at now, the only one marked as such: the box may still stand where an earlier one was. */
  readonly here: LogGoal['line'] | undefined;
  /** What is searched for: marked where a line holds it. */
  readonly words: string;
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
    if (goal === null || element === null) return;
    // By arithmetic, not by reading the browser back: the box may not be laid out (or may clamp).
    // `rows` is rounded up and the box has a padding, so the end is asked for two rows further: the browser stops at the true end, and the
    // last line, which says what failed, is whole.
    const end = Math.max(0, (lines.length - rows + 2) * rowPx);
    const at = goal.line === 'end' ? end : Math.min(end, Math.max(0, (goal.line - offset - rows / 2) * rowPx));
    element.scrollTop = at;
    setTop(at);
    // Somebody asked for this line (a search, "Go to the end"): the box itself may reach out of the window.
    if (goal.ask > 0) element.scrollIntoView?.({ block: 'nearest' });
  }, [goal, lines.length, offset, rows, rowPx]);
  const start = Math.max(0, Math.floor(top / rowPx) - OVERSCAN);
  const stop = Math.min(lines.length, start + rows + OVERSCAN * 2);
  const onScroll = (event: UIEvent<HTMLDivElement>): void => setTop(event.currentTarget.scrollTop);
  return (
    <section
      ref={box}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region has to take the keyboard to be scrolled by it
      tabIndex={0}
      aria-label={label}
      data-ci-log-box=""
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
                className={`flex${here === index ? ' bg-accent-bg' : ''}`}
                style={{ height: `${ROW_REM}rem`, lineHeight: `${ROW_REM}rem` }}
                data-ci-log-line={index + 1}
                data-ci-log-here={here === index ? '' : undefined}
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
                  {cutAt(line, words).map((part, place) =>
                    // The parts are places in one line: every second one is what was searched for.
                    // biome-ignore lint/suspicious/noArrayIndexKey: a line's parts never move
                    place % 2 === 1 ? <mark key={place}>{part}</mark> : part,
                  )}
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
function LogLines({
  lines,
  label,
  words,
  asked,
}: {
  readonly lines: readonly string[];
  readonly label: string;
  readonly words: string;
  /** The line a search stands at. */
  readonly asked: LogGoal | null;
}) {
  const pages = Math.max(1, Math.ceil(lines.length / LOG_PAGE_LINES));
  const pageOf = (goal: LogGoal): number =>
    goal.line === 'end' ? pages - 1 : Math.min(pages - 1, Math.floor(goal.line / LOG_PAGE_LINES));
  const [goal, setGoal] = useState<LogGoal | null>(asked ?? { line: 'end', ask: 0 });
  const [page, setPage] = useState(() => (goal === null ? 0 : pageOf(goal)));
  const [seen, setSeen] = useState(asked);
  if (seen !== asked) {
    setSeen(asked);
    if (asked !== null) {
      setGoal(asked);
      setPage(pageOf(asked));
    }
  }
  const current = Math.min(page, pages - 1);
  const first = current * LOG_PAGE_LINES;
  const shown = lines.slice(first, first + LOG_PAGE_LINES);
  const step = (to: number): void => {
    setPage(to);
    setGoal(null);
  };
  const go = (line: LogGoal['line']): void => {
    const next = { line, ask: (goal?.ask ?? 0) + 1 };
    setGoal(next);
    setPage(pageOf(next));
  };
  return (
    <div className="grid gap-0.5">
      <LogPage
        key={current}
        lines={shown}
        first={first}
        total={lines.length}
        label={label}
        goal={goal}
        here={asked?.line}
        words={words}
      />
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
          <>
            <button type="button" className={linkButton} onClick={() => go(0)}>
              Go to the start
            </button>
            <button type="button" className={linkButton} onClick={() => go('end')}>
              Go to the end ({lines.length} lines)
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function LogStep({
  step,
  jobName,
  first,
  words,
  asked,
}: {
  readonly step: CiLogStep;
  readonly jobName: string;
  /** Open from the start. */
  readonly first: boolean;
  readonly words: string;
  /** The line of this step a search stands at: the step opens there. */
  readonly asked: LogGoal | null;
}) {
  const [open, setOpen] = useState(first);
  const [seen, setSeen] = useState<LogGoal | null>(null);
  if (seen !== asked) {
    setSeen(asked);
    if (asked !== null) setOpen(true);
  }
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
      {open && <LogLines asked={asked} label={`Log of ${step.name} in ${jobName}`} lines={lines} words={words} />}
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

const allText = (steps: readonly CiLogStep[]): string => steps.map(step => `${step.name}\n${step.text}`).join('\n\n');

/** The log's steps with a search over all of them. */
function LogBody({ log, jobName }: { readonly log: CiJobLog; readonly jobName: string }) {
  const steps = useMemo(() => failedFirst(log.steps), [log.steps]);
  const [typed, setTyped] = useState('');
  // A long log is searched after the letter is on screen, never before it.
  const words = useDeferredValue(typed);
  const matches = useMemo(() => searchLog(steps, words), [steps, words]);
  const [stand, setStand] = useState<{ readonly words: string; readonly at: number; readonly ask: number } | null>(
    null,
  );
  const total = matches.found.length;
  const at = stand !== null && stand.words === words && stand.at < total ? stand.at : undefined;
  const here = at === undefined ? undefined : matches.found[at];
  const goal = useMemo<LogGoal | null>(
    () => (here === undefined || stand === null ? null : { line: here.line, ask: stand.ask }),
    [here, stand],
  );
  const move = (by: 1 | -1, asked = typed): void => {
    // Enter pressed right behind the last letter: the search on screen is still the one before it, so this one is made for what the box holds.
    const settled = asked === words;
    const count = settled ? total : searchLog(steps, asked).found.length;
    if (count === 0) return;
    const from = settled ? at : undefined;
    const next = from === undefined ? (by === 1 ? 0 : count - 1) : (from + by + count) % count;
    setStand({ words: asked, at: next, ask: (stand?.ask ?? 0) + 1 });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    move(event.shiftKey ? -1 : 1, event.currentTarget.value);
  };
  const whole = useMemo(() => allText(log.steps), [log.steps]);
  // The failed steps are open; with none, the last one that says anything.
  const last = log.steps.findLast(step => step.text !== '');
  const opens = (step: CiLogStep): boolean => step.failed || (steps[0]?.failed !== true && step === last);
  const count = `${String(total)}${matches.more ? '+' : ''}`;
  return (
    <>
      <search className="flex min-w-0 flex-wrap items-center gap-1">
        <input
          aria-label={`Search the log of ${jobName}`}
          className="kt-input min-w-0 flex-[1_1_10rem]"
          data-ci-log-search=""
          onChange={event => setTyped(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Search the log"
          type="search"
          value={typed}
        />
        <button
          aria-label="Line before"
          className="kt-btn kt-btn--sm"
          disabled={total === 0}
          onClick={() => move(-1)}
          type="button"
        >
          <ChevronUp aria-hidden="true" size={14} />
        </button>
        <button
          aria-label="Next line"
          className="kt-btn kt-btn--sm"
          disabled={total === 0}
          onClick={() => move(1)}
          type="button"
        >
          <ChevronDown aria-hidden="true" size={14} />
        </button>
        <span aria-live="polite" className="text-meta tabular-nums text-muted" data-ci-log-found={count}>
          {words.trim() === ''
            ? ''
            : total === 0
              ? 'No line has it'
              : `${at === undefined ? '' : `${String(at + 1)} of `}${count} ${total === 1 ? 'line' : 'lines'}`}
        </span>
        <CopyButton label={`Copy the whole log of ${jobName}`} text={whole} write={browserClipboardWriter()} />
      </search>
      {steps.map((step, index) => (
        <LogStep
          asked={here?.step === index ? goal : null}
          first={opens(step)}
          jobName={jobName}
          key={`${step.number ?? 'x'}-${step.name}`}
          step={step}
          words={words}
        />
      ))}
    </>
  );
}

export interface JobLogProps {
  readonly client: PullsClient;
  readonly scope: CiScope;
  readonly jobId: number;
  readonly jobName: string;
  /** Reads it as soon as it is drawn. False: on a press ("Show log"). */
  readonly read: boolean;
  /** Has the job ended? GitHub gives a log only then. */
  readonly ended: boolean;
}

export function JobLogView({ client, scope, jobId, jobName, read, ended }: JobLogProps) {
  const [load, setLoad] = useState<Load>({ kind: 'idle' });
  const [round, setRound] = useState(0);
  const wanted = ended && (read || round > 0);
  // The page's own client and scope stay put; only a press (`round`) or another job re-reads.
  const reading = useRef({ client, scope });
  reading.current = { client, scope };
  // biome-ignore lint/correctness/useExhaustiveDependencies: a press (`round`) reads again
  useEffect(() => {
    if (!wanted) return undefined;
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
  }, [wanted, round, jobId]);
  if (!ended)
    return (
      <p className="m-0 py-1 text-meta text-muted" data-ci-log="not-yet">
        GitHub gives this job’s log when the job has ended. Its steps are below.
      </p>
    );
  return (
    <div className="grid gap-1 pt-1" data-ci-log={jobId}>
      {load.kind === 'idle' && !read && (
        <button type="button" className="kt-btn kt-btn--sm justify-self-start" onClick={() => setRound(1)}>
          Show log<span className="sr-only"> for {jobName}</span>
        </button>
      )}
      {load.kind === 'loading' && <Loading compact kind="panel" label="Reading the log…" />}
      {load.kind === 'failed' && (
        <p className="m-0 text-meta text-warn" role="alert" data-ci-log-failed-read="">
          {load.failure.message}{' '}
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
          {load.log.steps.length > 0 && <LogBody jobName={jobName} log={load.log} />}
        </div>
      )}
    </div>
  );
}

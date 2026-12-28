/**
 * A job's log: how it is read, and one step's lines in a monospace viewer, THE END FIRST (that is where a job says what went wrong). Lines
 * are numbered inside each step, and a long line scrolls sideways inside its own box so a phone's page never does. The text is drawn as
 * text, never as markup, and only the rows near the viewport are ever in the page. Whose lines they are is `ci-steps.tsx`'s: the log of a
 * step folds open under that step's own row.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type UIEvent } from 'react';
import type { CiJobLog } from '../../../contract/job-log.ts';
import { type PullsClient, pullsApi, repoParams } from '../../lib/client.ts';
import { type CiFailure, type CiScope, failureOf } from './ci-api.ts';
import { cutAt } from './log-search.ts';

type LogLoad =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly log: CiJobLog }
  | { readonly kind: 'failed'; readonly failure: CiFailure };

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
export interface LogGoal {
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
export function LogLines({
  text,
  label,
  words,
  asked,
}: {
  readonly text: string;
  readonly label: string;
  readonly words: string;
  /** The line a search stands at. */
  readonly asked: LogGoal | null;
}) {
  const lines = useMemo(() => text.split('\n'), [text]);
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

/** What the person is told when the log is not whole: the front was cut, or the end was never read. */
export function cutNote(log: CiJobLog): string | undefined {
  const mib = (bytes: number): string => (bytes / (1024 * 1024)).toFixed(0);
  if (log.endMissing)
    return `The log is too large to read to its end, so this is the last part of the first ${mib(log.totalBytes)} MiB we could read. Its real end, and any failure there, is on GitHub.`;
  if (log.truncated) return 'The log is long, so only its end is shown. The start is on GitHub.';
  return undefined;
}

export interface JobLogSource {
  readonly client: PullsClient;
  readonly scope: CiScope;
}

/** A job's log, read once `wanted`; `read` asks for it, and again after a refusal. */
export function useJobLog(
  source: JobLogSource | undefined,
  jobId: number,
  wanted: boolean,
): { readonly load: LogLoad; readonly read: () => void } {
  const [load, setLoad] = useState<LogLoad>({ kind: 'idle' });
  const [round, setRound] = useState(0);
  const go = source !== undefined && (wanted || round > 0);
  // The page's own client and scope stay put; only a press (`round`) or another job re-reads.
  const reading = useRef(source);
  reading.current = source;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a press (`round`) reads again
  useEffect(() => {
    const from = reading.current;
    if (!go || from === undefined) return undefined;
    const abort = new AbortController();
    setLoad({ kind: 'loading' });
    pullsApi(from.client)
      .jobLog({ params: { ...repoParams(from.scope), jobId: String(jobId) }, signal: abort.signal })
      .then(
        log => {
          if (!abort.signal.aborted) setLoad({ kind: 'ready', log });
        },
        (cause: unknown) => {
          if (!abort.signal.aborted) setLoad({ kind: 'failed', failure: failureOf(cause) });
        },
      );
    return () => abort.abort();
  }, [go, round, jobId]);
  return { load, read: useCallback(() => setRound(previous => previous + 1), []) };
}

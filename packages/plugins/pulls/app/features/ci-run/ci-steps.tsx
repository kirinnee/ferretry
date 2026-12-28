/**
 * What stands under an open job: ONE list of its steps, each with its status, its duration, its bar and its log. The log folds open under
 * the step's own row. The failed steps are open; with none, the last one that wrote something is. Above the list a search runs over the
 * whole log, stands at each line that holds the words and opens the step it is in. The rows stand whether or not there is a log yet; a
 * press on one reads it.
 */
import { browserClipboardWriter, CopyButton, Loading, useMotionAllowed } from '@ferretry/app/ui';
import { ChevronDown, ChevronRight, ChevronUp, Turtle } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useDeferredValue, useId, useMemo, useState } from 'react';
import type { CiJobLog, CiLogStep } from '../../../contract/job-log.ts';
import type { CiJob, CiStep } from '../../../contract/wire.ts';
import {
  drawnSpan,
  durationText,
  formatDuration,
  jobFrame,
  jobSettled,
  shownStepStatus,
  STATUS_WORD,
  STEPS_FIRST_PAGE,
  stepSpan,
} from './ci-format.ts';
import { cutNote, type JobLogSource, type LogGoal, LogLines, useJobLog } from './ci-log.tsx';
import { STATUS_FILL, StatusIcon } from './ci-status.tsx';
import { searchLog } from './log-search.ts';
import { type JobRow, jobRows, type LogPart, opensByItself, sharedNote } from './step-rows.ts';

const ROW_GRID =
  'grid min-h-control min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] content-center items-center gap-x-sm gap-y-0.5 py-1 text-left [@container(min-width:560px)]:grid-cols-[minmax(0,2fr)_minmax(0,3fr)_4.5rem]';

/** A row's head: a button when there is something to fold open, else plain words at the same place. */
function RowHead({
  open,
  controls,
  onPress,
  children,
}: {
  readonly open: boolean;
  readonly controls: string;
  readonly onPress: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  if (onPress === undefined) return <div className={ROW_GRID}>{children}</div>;
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={open ? controls : undefined}
      onClick={onPress}
      className={`${ROW_GRID} bg-transparent`}
    >
      {children}
    </button>
  );
}

const Chevron = ({ open, shown }: { readonly open: boolean; readonly shown: boolean }) => (
  <ChevronRight
    aria-hidden="true"
    size={14}
    className={`shrink-0 text-muted transition-transform motion-reduce:transition-none ${open ? 'rotate-90' : ''} ${shown ? '' : 'invisible'}`}
  />
);

/** A step's duration and its bar inside the job's own span (what share of the job it took, and where it sat). */
function StepTime({ step, job, nowMs, runLive }: StepTiming) {
  // A job that is over ticks nothing, and a step in it is drawn stopped, never spinning.
  const ticking = runLive && job.live === true && !jobSettled(job);
  const status = shownStepStatus(step, job);
  const span = stepSpan(step, jobFrame(job, nowMs, runLive), nowMs, ticking);
  const drawn = span === undefined ? undefined : drawnSpan(span);
  const live = ticking && step.live === true;
  const moving = useMotionAllowed();
  return (
    <>
      <span
        className="mono text-right text-cell tabular-nums text-fg-soft [@container(min-width:560px)]:order-3"
        data-ci-duration={live ? 'live' : 'done'}
      >
        {durationText(step, nowMs, ticking)}
        {live && <span className="ml-1 font-sans text-2xs text-accent">live</span>}
      </span>
      {/* The bar is a picture of the duration beside it; the number is the information. */}
      <span
        aria-hidden="true"
        className="relative col-span-2 h-1.5 rounded-full bg-border [@container(min-width:560px)]:order-2 [@container(min-width:560px)]:col-span-1"
      >
        {drawn !== undefined && (
          <span
            className={`absolute inset-y-0 min-w-[3px] rounded-full ${STATUS_FILL[status]}${live && moving ? ' animate-pulse' : ''}`}
            style={{ left: `${drawn.left}%`, width: `${drawn.width}%` }}
          />
        )}
      </span>
    </>
  );
}

interface StepTiming {
  readonly step: CiStep;
  readonly job: CiJob;
  readonly nowMs: number;
  /** Is the run live? A step only ticks while its job and its run are live too. */
  readonly runLive: boolean;
}

/** The step's name with what is said of it. */
function StepName({ step, job, slowest }: Pick<StepTiming, 'step' | 'job'> & { readonly slowest: boolean }) {
  const status = shownStepStatus(step, job);
  return (
    <>
      <StatusIcon status={status} size={14} />
      <span
        className={`min-w-0 text-cell [overflow-wrap:anywhere] ${step.status === 'skipped' ? 'text-faint' : 'text-fg'}`}
      >
        {step.name}
      </span>
      <span className="sr-only">, {STATUS_WORD[status]}</span>
      {slowest && (
        <span className="inline-flex shrink-0 items-center gap-0.5 rounded-control border border-warn-border bg-warn-bg px-1 text-meta font-medium text-warn">
          <Turtle aria-hidden="true" size={12} />
          Slowest
        </span>
      )}
      {step.clamped === true && (
        <span
          className="shrink-0 text-2xs text-faint"
          title="This step’s clock disagreed with its job’s; it is drawn inside the job."
        >
          adjusted
        </span>
      )}
    </>
  );
}

/** Where a search stands: the words, the match, and a count that moves when the same one is asked for again. */
interface Stand {
  readonly words: string;
  readonly at: number;
  readonly ask: number;
}

const allText = (log: CiJobLog): string => log.steps.map(step => `${step.name}\n${step.text}`).join('\n\n');

/** The search over the whole log, and what it stands at. `onStand` opens the part a line is in. */
function useLogSearch(parts: readonly LogPart[], onStand: (log: CiLogStep) => void) {
  const [typed, setTyped] = useState('');
  // A long log is searched after the letter is on screen, never before it.
  const words = useDeferredValue(typed);
  const texts = useMemo(() => parts.map(part => part.log), [parts]);
  const matches = useMemo(() => searchLog(texts, words), [texts, words]);
  const [stand, setStand] = useState<Stand | null>(null);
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
    const { found } = settled ? matches : searchLog(texts, asked);
    if (found.length === 0) return;
    const from = settled ? at : undefined;
    const next = from === undefined ? (by === 1 ? 0 : found.length - 1) : (from + by + found.length) % found.length;
    setStand({ words: asked, at: next, ask: (stand?.ask ?? 0) + 1 });
    const log = texts[found[next]?.step ?? -1];
    if (log !== undefined) onStand(log);
  };
  const count = `${String(total)}${matches.more ? '+' : ''}`;
  const said =
    words.trim() === ''
      ? ''
      : total === 0
        ? 'No line has it'
        : `${at === undefined ? '' : `${String(at + 1)} of `}${count} ${total === 1 ? 'line' : 'lines'}`;
  return {
    typed,
    setTyped,
    words,
    total,
    count,
    said,
    move,
    goal,
    log: here === undefined ? undefined : texts[here.step],
  };
}

function LogSearch({
  search,
  jobName,
  log,
}: {
  readonly search: ReturnType<typeof useLogSearch>;
  readonly jobName: string;
  readonly log: CiJobLog;
}) {
  const whole = useMemo(() => allText(log), [log]);
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    search.move(event.shiftKey ? -1 : 1, event.currentTarget.value);
  };
  return (
    <search className="flex min-w-0 flex-wrap items-center gap-1">
      <input
        aria-label={`Search the log of ${jobName}`}
        className="kt-input min-w-0 flex-[1_1_10rem]"
        data-ci-log-search=""
        onChange={event => search.setTyped(event.target.value)}
        onKeyDown={onKeyDown}
        placeholder="Search the log"
        type="search"
        value={search.typed}
      />
      <button
        aria-label="Line before"
        className="kt-btn kt-btn--sm"
        disabled={search.total === 0}
        onClick={() => search.move(-1)}
        type="button"
      >
        <ChevronUp aria-hidden="true" size={14} />
      </button>
      <button
        aria-label="Next line"
        className="kt-btn kt-btn--sm"
        disabled={search.total === 0}
        onClick={() => search.move(1)}
        type="button"
      >
        <ChevronDown aria-hidden="true" size={14} />
      </button>
      <span aria-live="polite" className="text-meta tabular-nums text-muted" data-ci-log-found={search.count}>
        {search.said}
      </span>
      <CopyButton label={`Copy the whole log of ${jobName}`} text={whole} write={browserClipboardWriter()} />
    </search>
  );
}

export interface JobStepsProps {
  readonly job: CiJob;
  readonly nowMs: number;
  /** Is the run itself live? A job and its steps only tick while it is. */
  readonly runLive: boolean;
  /** The step number that took longest in the whole run, when it is in this job. */
  readonly slowestStep: number | undefined;
  /** What reads a log; without it the job only links to GitHub. */
  readonly logs: JobLogSource | undefined;
  /** Its log is read as soon as it is drawn; else on a press ("Show log", or a step). */
  readonly readLog: boolean;
}

export function JobSteps({ job, nowMs, runLive, slowestStep, logs, readLog }: JobStepsProps) {
  const source = job.status === 'skipped' ? undefined : logs;
  // GitHub gives a log only when the job has ended.
  const ended = jobSettled(job);
  const { load, read } = useJobLog(ended ? source : undefined, job.id, readLog);
  const log = load.kind === 'ready' ? load.log : undefined;
  const { rows, parts } = useMemo(() => jobRows(job.steps, log?.steps ?? []), [job.steps, log]);
  // How many rows are drawn: a job may carry 500 steps, so a page of them at first, then twice as many each time asked.
  const [limit, setLimit] = useState(STEPS_FIRST_PAGE);
  /** What a person folded open or shut; the rest is as `opensByItself` says. */
  const [chosen, setChosen] = useState<ReadonlyMap<CiLogStep, boolean>>(new Map());
  /** The steps pressed while there was no log yet: they are open once it is here. */
  const [pressed, setPressed] = useState<ReadonlySet<number>>(new Set());
  const byItself = useMemo(() => opensByItself(parts), [parts]);
  const fold = (each: CiLogStep, open: boolean): void => setChosen(previous => new Map(previous).set(each, open));
  const search = useLogSearch(parts, each => fold(each, true));
  const foldId = useId();
  const isOpen = ({ log: each, steps }: LogPart): boolean =>
    chosen.get(each) ??
    (steps.some(step => pressed.has(step.number)) || (byItself.has(each) && (each.failed || pressed.size === 0)));
  const press = (number: number): void => {
    const shut = load.kind === 'loading' && pressed.has(number);
    const next = new Set(pressed);
    if (shut) next.delete(number);
    else next.add(number);
    setPressed(next);
    if (load.kind !== 'loading') read();
  };
  // Drawn past the page too: the slowest step (the run's header names it), a failed one, and every one whose log is open or was: a row
  // does not go away because somebody folded it.
  const drawn = rows.filter(
    ({ step, part, holds }, at) =>
      at < limit ||
      (step !== undefined && (step.number === slowestStep || step.status === 'failed')) ||
      (part !== undefined && holds && (isOpen(part) || byItself.has(part.log) || chosen.has(part.log))),
  );
  const left = rows.length - drawn.length;
  const readable = source !== undefined && ended;

  const drawRow = ({ key, step, part, holds }: JobRow): ReactNode => {
    const waits = readable && log === undefined && step !== undefined && step.status !== 'skipped';
    const asked = step !== undefined && pressed.has(step.number);
    const open = part === undefined ? waits && asked : isOpen(part);
    const id = `${foldId}-${part?.steps.at(-1)?.number ?? key}`;
    const onPress =
      part !== undefined
        ? () => fold(part.log, !open)
        : waits && step !== undefined
          ? () => press(step.number)
          : undefined;
    const name = step?.name ?? part?.log.name ?? '';
    const note = part === undefined ? undefined : sharedNote(part);
    // The log holds the error and no step of it says that it failed.
    const errorHere = part !== undefined && part.log.failed && !part.steps.some(each => each.status === 'failed');
    return (
      <li
        key={key}
        data-ci-step={step?.number}
        data-ci-slowest={step?.number === slowestStep && step ? 'true' : undefined}
      >
        <div className="flex items-center gap-1">
          <RowHead controls={id} onPress={onPress} open={open}>
            <span className="flex min-w-0 items-center gap-1.5">
              {readable && <Chevron open={open} shown={onPress !== undefined} />}
              {step === undefined ? (
                <span className="min-w-0 text-cell text-fg [overflow-wrap:anywhere]">{name}</span>
              ) : (
                <StepName job={job} slowest={step.number === slowestStep} step={step} />
              )}
              {errorHere && <span className="shrink-0 text-meta text-err">error in its log</span>}
            </span>
            {step !== undefined && <StepTime job={job} nowMs={nowMs} runLive={runLive} step={step} />}
          </RowHead>
          {part !== undefined && holds ? (
            <CopyButton
              label={`Copy the log of ${part.log.name} in ${job.name}`}
              text={part.log.text}
              touch
              write={browserClipboardWriter()}
            />
          ) : (
            readable && <span aria-hidden="true" className="w-[var(--control-h)] min-w-[44px] shrink-0" />
          )}
        </div>
        {part !== undefined && holds && open && (
          <section
            className="grid gap-0.5 pb-1.5"
            data-ci-log-failed={part.log.failed ? 'true' : undefined}
            data-ci-log-step={part.log.number ?? part.log.name}
            id={id}
          >
            {note !== undefined && (
              <p className="m-0 text-meta text-muted [overflow-wrap:anywhere]" data-ci-log-shared="">
                {note}
              </p>
            )}
            <LogLines
              asked={search.log === part.log ? search.goal : null}
              label={`Log of ${part.log.name} in ${job.name}`}
              text={part.log.text}
              words={search.words}
            />
          </section>
        )}
        {waits && asked && load.kind === 'loading' && (
          <p className="m-0 pb-1 text-meta text-muted" id={id}>
            Reading the log…
          </p>
        )}
        {log !== undefined && asked && part === undefined && (
          <p className="m-0 pb-1 text-meta text-muted" data-ci-log-none="">
            The log has no lines of its own for this step.
          </p>
        )}
      </li>
    );
  };

  return (
    <>
      {job.queuedMs > 0 && (
        <p className="m-0 py-0.5 text-meta text-muted" data-ci-queued={job.queuedMs}>
          Waited {formatDuration(job.queuedMs)} to start
        </p>
      )}
      {source !== undefined && !ended && (
        <p className="m-0 py-1 text-meta text-muted" data-ci-log="not-yet">
          GitHub gives this job’s log when the job has ended.
        </p>
      )}
      {readable && (
        <div className="grid gap-1 py-1" data-ci-log={job.id}>
          {load.kind === 'idle' && !readLog && (
            <button type="button" className="kt-btn kt-btn--sm justify-self-start" onClick={read}>
              Show log<span className="sr-only"> for {job.name}</span>
            </button>
          )}
          {load.kind === 'loading' && <Loading compact kind="panel" label="Reading the log…" />}
          {load.kind === 'failed' && (
            <p className="m-0 text-meta text-warn" role="alert" data-ci-log-failed-read="">
              {load.failure.message}{' '}
              <button type="button" className="text-accent underline-offset-2 hover:underline" onClick={read}>
                Try again
              </button>
            </p>
          )}
          {log !== undefined && (
            <div className="grid gap-0.5" data-ci-log-ready="">
              {cutNote(log) !== undefined && (
                <p className="m-0 text-meta text-muted" data-ci-log-cut={log.endMissing ? 'end' : 'start'}>
                  {cutNote(log)}
                </p>
              )}
              {log.steps.length === 0 ? (
                <p className="m-0 text-meta text-muted">The log is empty.</p>
              ) : (
                <LogSearch jobName={job.name} log={log} search={search} />
              )}
            </div>
          )}
        </div>
      )}
      {job.steps.length === 0 && (
        <p className="m-0 py-1 text-meta text-muted">
          {job.status === 'queued' ? 'This job has not started.' : 'GitHub listed no steps for this job.'}
        </p>
      )}
      {rows.length > 0 && (
        <ol className="m-0 list-none divide-y divide-border-soft p-0 [container-type:inline-size]">
          {drawn.map(drawRow)}
        </ol>
      )}
      {left > 0 && (
        <p className="m-0 flex flex-wrap items-center gap-x-sm py-1 text-meta text-muted" data-ci-more-steps={left}>
          <span aria-live="polite">
            Showing {drawn.length} of {rows.length} steps
          </span>
          <button
            type="button"
            onClick={() => setLimit(previous => previous * 2)}
            className="min-h-control rounded-control px-control-x text-accent underline-offset-2 hover:underline"
          >
            Show {Math.min(left, limit)} more<span className="sr-only"> steps of {job.name}</span>
          </button>
        </p>
      )}
    </>
  );
}

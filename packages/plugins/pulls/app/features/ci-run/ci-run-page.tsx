/**
 * The run page (r9 E9): one workflow run, its jobs and their steps with duration and an inline bar, the queue time, the
 * slowest step marked, a "Logs on GitHub" link per job, and live while anything still runs.
 *
 * Failed and running jobs open by themselves (they are what a person came to find); the rest stay shut until asked. A
 * person's own open/close is kept while the run refreshes underneath.
 */
import { QuoteSource } from '@ferretry/app';
import { ExternalLink, Loading } from '@ferretry/app/ui';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { CiRun } from '../../../contract/wire.ts';
import { CiFailedPanel } from './ci-failed.tsx';
import { type PullsClient, pullsApi, repoParams } from '../../lib/client.ts';
import { useGoTo } from '../../lib/go-to.ts';
import type { CiScope } from './ci-api.ts';
import {
  barMs,
  DEFAULT_OPEN_JOBS,
  formatDuration,
  isLive,
  needLookCount,
  opensByDefault,
  shortSha,
  slowestSentence,
  triggerWord,
} from './ci-format.ts';
import { CiJobView } from './ci-job.tsx';
import { runQuoteFrom } from './run-quote.ts';
import { RerunButton } from '../rerun/rerun-button.tsx';
import { StatusMark } from './ci-status.tsx';
import { useAttemptWatch, useLiveRead, useSecondClock } from './use-ci.ts';
import { slowestStep } from '../../../contract/ci-timing.ts';

export interface CiRunPageProps {
  readonly client: PullsClient;
  /** The machine the run is read from: without it no quote is offered from the page (a reference means nothing on another machine). */
  readonly daemon?: string;
  readonly scope: CiScope;
  readonly runId: number;
  readonly attempt?: number;
  /** The job a link led to: it is open, and the page stands at it. */
  readonly jobId?: number;
  /** Moves when it is asked for again: the page goes there again. */
  readonly asked?: number;
  /** Told the run's name once it is read (a tab is named by it). */
  readonly onNamed?: (name: string) => void;
  /** A fixed clock (a test, a screenshot): no timer starts and "now" is this instant. */
  readonly nowMs?: number;
}

function RunView({
  run,
  nowMs,
  refreshFailed,
  logs,
  onSent,
  jobId,
  asked,
}: {
  readonly jobId: number | undefined;
  readonly asked: number;
  readonly logs: { readonly client: PullsClient; readonly scope: CiScope };
  /** A re-run went out (or may have): read the run again until its new attempt shows. */
  readonly onSent: () => void;
  readonly run: CiRun;
  readonly nowMs: number;
  readonly refreshFailed: string | undefined;
}) {
  // The person's own choices; a job they never touched follows `opensByDefault` (a bounded few, never every failed job).
  const [chosen, setChosen] = useState<ReadonlyMap<number, boolean>>(new Map());
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const goal = jobId === undefined ? '' : `${String(asked)}/${String(jobId)}`;
  const [opened, setOpened] = useState('');
  if (goal !== opened) {
    setOpened(goal);
    if (jobId !== undefined) setChosen(new Map(chosen).set(jobId, true));
  }
  useGoTo(root, within => [...within.querySelectorAll<HTMLElement>(`[data-ci-job="${String(jobId)}"]`)], goal);
  // Its log comes later and is long: the box, which stands at the log's end, is brought into the window when it is there.
  useGoTo(
    root,
    within =>
      [...within.querySelectorAll<HTMLElement>(`[data-ci-job="${String(jobId)}"] [data-ci-log-box]`)].slice(0, 1),
    goal === '' ? '' : `${goal}/log`,
    false,
  );
  const byDefault = useMemo(() => opensByDefault(run.jobs), [run.jobs]);
  // Which logs are read by themselves: of a job somebody opened (or a link led to), and of the first red one. The others wait for a press.
  const firstRed = run.jobs.find(job => job.status === 'failed')?.id;
  const shut = needLookCount(run.jobs) - byDefault.size;
  // The slowest step is only named once the run has finished: a step still running has no final length.
  const slowest = isLive(run) ? undefined : slowestStep(run, nowMs);
  // Nothing ticks once the run is final, so the slowest step is read at E8's own bounds.
  const slowestMs = slowest === undefined ? 0 : (barMs(slowest.step, nowMs, false) ?? 0);
  const runLive = run.live === true;
  const wall = runLive ? Math.max(run.wallMs, nowMs - Date.parse(run.createdAt)) : run.wallMs;
  return (
    <article
      className="mx-auto grid w-full max-w-3xl grid-cols-[minmax(0,1fr)] gap-sm"
      data-ci-run-page={run.id}
      data-ci-run-status={run.status}
      ref={setRoot}
    >
      <header className="kt-panel grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1 p-panel">
        <div className="flex flex-wrap items-center gap-x-sm gap-y-1">
          <h2 className="m-0 min-w-0 text-title font-semibold text-fg [overflow-wrap:anywhere]">{run.name}</h2>
          <StatusMark status={run.status} />
          {isLive(run) && <span className="text-meta font-medium text-accent">Live</span>}
          {run.attempt > 1 && (
            <span className="rounded-control border border-border-strong px-1 text-2xs text-fg-soft">
              Attempt {run.attempt}
            </span>
          )}
        </div>
        <p className="m-0 text-meta text-muted">
          {triggerWord(run.trigger)} · <span className="mono">{shortSha(run.headSha)}</span>
          {run.url !== undefined && (
            <>
              {' · '}
              <ExternalLink href={run.url} className="text-accent underline-offset-2 hover:underline">
                Open run on GitHub
              </ExternalLink>
            </>
          )}
        </p>
        <dl className="m-0 mt-1 flex flex-wrap gap-x-md gap-y-sm">
          <Fact term="Total" value={formatDuration(wall)} />
          {run.jobs.length > 0 && <Fact term="Queue wait" value={formatDuration(run.queuedMs)} />}
          {run.jobs.length > 0 && <Fact term="Jobs" value={String(run.jobs.length)} />}
        </dl>
        <RerunButton client={logs.client} scope={logs.scope} run={run} onSent={onSent} />
        {slowest !== undefined && (
          <p className="m-0 text-meta text-fg-soft [overflow-wrap:anywhere]" data-ci-slowest-line="true">
            {slowestSentence(slowest.job.name, slowest.step.name, slowestMs)}
          </p>
        )}
      </header>
      {refreshFailed !== undefined && (
        <p className="m-0 text-meta text-muted" role="status">
          Could not refresh: {refreshFailed}. Showing the last read.
        </p>
      )}
      {run.jobs.length === 0 ? (
        <p className="kt-panel m-0 p-panel text-ui text-muted">
          This CI reports a single check, not jobs and steps
          {run.url === undefined ? '.' : '. Its details are on GitHub.'}
        </p>
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-sm">
          {shut > 0 && (
            <p className="m-0 px-1 text-meta text-muted" data-ci-shut-jobs={shut}>
              {shut} more {shut === 1 ? 'job needs' : 'jobs need'} a look: only the first {DEFAULT_OPEN_JOBS} open by
              themselves.
            </p>
          )}
          {run.jobs.map(job => (
            <CiJobView
              key={job.id}
              job={job}
              nowMs={nowMs}
              runLive={runLive}
              open={chosen.get(job.id) ?? byDefault.has(job.id)}
              onToggle={() =>
                setChosen(previous => new Map(previous).set(job.id, !(previous.get(job.id) ?? byDefault.has(job.id))))
              }
              slowestStep={slowest?.job.id === job.id ? slowest.step.number : undefined}
              logs={logs}
              readLog={chosen.get(job.id) === true || (jobId === undefined && job.id === firstRed)}
            />
          ))}
        </div>
      )}
    </article>
  );
}

function Fact({ term, value }: { readonly term: string; readonly value: string }) {
  return (
    <div>
      <dt className="m-0 text-label font-semibold uppercase tracking-label text-faint">{term}</dt>
      <dd className="mono m-0 text-row tabular-nums text-fg">{value}</dd>
    </div>
  );
}

export function CiRunPage({
  client,
  daemon,
  scope,
  runId,
  attempt,
  jobId,
  asked = 0,
  onNamed,
  nowMs: fixedNow,
}: CiRunPageProps) {
  const key = `${scope.project}/${scope.repo.owner}/${scope.repo.name}/${runId}/${attempt ?? ''}`;
  const { watch, watching } = useAttemptWatch();
  const { state, reload, refresh } = useLiveRead(
    key,
    (signal, press) =>
      pullsApi(client).run({
        params: { ...repoParams(scope), runId: String(runId) },
        ...(attempt === undefined ? {} : { query: { attempt: String(attempt) } }),
        quiet: true,
        signal,
        ...press,
      }),
    run => isLive(run) || watching(),
  );
  const onSent = useCallback(() => {
    watch();
    refresh();
  }, [watch, refresh]);
  const name = state.kind === 'ready' ? state.value.name : undefined;
  useEffect(() => {
    if (name !== undefined && name !== '') onNamed?.(name);
  }, [name, onNamed]);
  const now = useSecondClock(state.kind === 'ready' && isLive(state.value), fixedNow);
  if (state.kind === 'loading') return <Loading kind="page" compact label="Reading this run…" />;
  if (state.kind === 'failed') return <CiFailedPanel failure={state.failure} onRetry={reload} />;
  const view = (
    <RunView
      logs={{ client, scope }}
      run={state.value}
      nowMs={now}
      refreshFailed={state.refreshFailed?.message}
      onSent={onSent}
      jobId={jobId}
      asked={asked}
    />
  );
  // The app's own Quote button stands at words marked on this page; they say which run, and which log and lines when they are a log's.
  return daemon === undefined ? (
    view
  ) : (
    <QuoteSource at={marked => runQuoteFrom(marked, scope.repo, runId)} daemon={daemon}>
      {view}
    </QuoteSource>
  );
}

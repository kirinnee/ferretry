import {
  type CloseAskRequest,
  useCloseSurfaceAsk,
  useWorkspaceInstanceList,
  useWorkspaceInstances,
} from '@ferretry/app';
import { Button, Loading, usePanelOnScreen } from '@ferretry/app/ui';
/**
 * BACKGROUND JOBS, under the Processes list (docs/jobs.md): the commands the keeper runs for this ferret — name, state, age, exit
 * code — and, opened, the tail of each one's log. A job is not a process of the agent's: it lives in the daemon-owned tmux
 * server, so it is listed here from the daemon's own record and stays after the agent that started it was moved.
 *
 * The list is polled while the section is mounted; a log only while its row is open and the job runs. A failed read keeps the last
 * answer on screen and says so; it never blanks the list.
 */
import { endpointsClient } from '@ferretry/kernel/manifest';
import { useEffect, useState } from 'react';
import { type JobListView, type JobOutputView, type JobView, TerminalsEndpoints } from '../../../contract/index.ts';
import { jobInstance } from '../../lib/instance-tabs.ts';
import { type ProcessCalls, stopJob } from '../../lib/session-processes.ts';
import type { DaemonSessionScope } from '../../shell.ts';

const JOBS_POLL_MS = 3_000;
const JOB_LOG_POLL_MS = 1_500;
/** The list is the tab row's (a background job is a tab): behind another tab it is read this often, no faster. */
const JOBS_HIDDEN_POLL_MS = 60_000;
const JOB_LOG_TAIL_LINES = 200;

export interface JobsSectionProps {
  readonly client: ProcessCalls;
  readonly scope: DaemonSessionScope;
  readonly now?: () => number;
  readonly pollMs?: number;
}

/** "running", "exit 0", "exit 143 (TERM)" or "lost". */
export function jobStateText(job: JobView): string {
  if (job.state === 'running') return 'running';
  if (job.state === 'lost') return 'lost';
  return job.signal === undefined
    ? `exit ${String(job.exitCode ?? '?')}`
    : `exit ${String(job.exitCode ?? '?')} (${job.signal})`;
}

/** Who stopped an ended job, in the owner's words: "stopped by you", "stopped by its ferret", "stopped by the Warden". */
export function jobStoppedText(job: JobView): string | undefined {
  if (job.stoppedBy === undefined) return undefined;
  if (job.stoppedBy.by === 'owner') return 'stopped by you';
  return job.stoppedBy.by === 'warden' ? 'stopped by the Warden' : 'stopped by its ferret';
}

/** The job's age in the coarsest sensible unit. */
export function jobAgeText(job: JobView, nowMs: number): string {
  const seconds = Math.max(0, Math.round((nowMs - Date.parse(job.startedAt)) / 1_000));
  if (seconds < 90) return `${String(seconds)}s`;
  if (seconds < 5_400) return `${String(Math.round(seconds / 60))}m`;
  if (seconds < 172_800) return `${String(Math.round(seconds / 3_600))}h`;
  return `${String(Math.round(seconds / 86_400))}d`;
}

/**
 * WHEN STOPPING A JOB ASKS (owner ruling, 18 Dec 2026: ask ONCE, only when something is using it): a running job with a
 * live attachment (a ferret is waiting on its output) or one a ferret started. A job a person started that nobody waits on,
 * and one that already ended, stops (or needs no stop) without a question.
 */
export function jobStopAsk(job: JobView): CloseAskRequest | undefined {
  if (job.state !== 'running') return undefined;
  const waiting = job.attachments > 0;
  if (!waiting && job.startedBy.by !== 'agent') return undefined;
  return {
    key: `job:${job.id}`,
    title: `Stop ${job.name}?`,
    message: waiting
      ? 'A ferret is waiting on this job. Stopping it ends its command.'
      : 'A ferret started this job. Stopping it ends its command.',
    confirmLabel: 'Stop',
  };
}

function JobLog({
  client,
  scope,
  job,
  pollMs,
}: {
  client: ProcessCalls;
  scope: DaemonSessionScope;
  job: JobView;
  pollMs: number;
}) {
  const [text, setText] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async (): Promise<void> => {
      let again = true;
      try {
        const view: JobOutputView = await endpointsClient(TerminalsEndpoints, client).jobOutput({
          params: { ferretId: scope.sessionId, jobId: job.id },
          query: { tail: String(JOB_LOG_TAIL_LINES) },
          quiet: true,
        });
        if (live) {
          setText(view.text);
          setProblem(null);
        }
        again = !view.ended;
      } catch (error) {
        if (live) setProblem(error instanceof Error ? error.message : 'the log could not be read');
      }
      if (live && again) timer = setTimeout(() => void read(), pollMs);
    };
    void read();
    return () => {
      live = false;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [client, scope.sessionId, job.id, pollMs]);
  return (
    <div className="fy-proc-job-log" data-job-log={job.id}>
      {problem === null ? null : (
        <p className="text-meta text-err" role="status">
          Could not read the log — {problem}
        </p>
      )}
      {text === null ? (
        // Waiting only while no read has answered at all: a refusal ends the wait (the line above says why) and lets the bar go.
        problem === null ? (
          <Loading kind="bar" label="Loading…" />
        ) : null
      ) : (
        <pre className="fy-proc-job-log__text">{text === '' ? '(no output yet)' : text}</pre>
      )}
    </div>
  );
}

export function JobsSection({ client, scope, now = Date.now, pollMs: onShowPollMs = JOBS_POLL_MS }: JobsSectionProps) {
  const owner = useWorkspaceInstances();
  const onScreen = usePanelOnScreen();
  const pollMs = onScreen ? onShowPollMs : Math.max(onShowPollMs, JOBS_HIDDEN_POLL_MS);
  const [list, setList] = useState<JobListView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  // Bumped after a stop so the list is read again at once, not at the next poll.
  const [reads, setReads] = useState(0);
  const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set());
  const [stopProblem, setStopProblem] = useState<string | null>(null);
  const closeAsk = useCloseSurfaceAsk();
  /** THE ONE STOP of this section: asks only when a ferret is using the job, then calls the daemon's stop route once. */
  const requestStop = async (job: JobView): Promise<boolean> => {
    const request = jobStopAsk(job);
    if (request !== undefined && !(await closeAsk.ask(request))) return false;
    setStopping(current => new Set(current).add(job.id));
    setStopProblem(null);
    try {
      const stopped = await stopJob(client, scope, job.id);
      setList(current =>
        current === null
          ? current
          : { ...current, jobs: current.jobs.map(one => (one.id === stopped.id ? stopped : one)) },
      );
    } catch (error) {
      setStopProblem(error instanceof Error ? error.message : 'the job could not be stopped');
    } finally {
      setStopping(current => new Set([...current].filter(id => id !== job.id)));
      setReads(count => count + 1);
    }
    return true;
  };
  const [opened, setOpened] = useState<readonly string[]>(
    () =>
      owner
        ?.list()
        .filter(tab => tab.key.startsWith('terminals.processes:'))
        .map(tab => tab.key.slice('terminals.processes:'.length)) ?? [],
  );
  const workspace = useWorkspaceInstanceList(
    'terminals.processes',
    (list?.jobs ?? []).filter(job => opened.includes(job.id)).map(jobInstance),
    {
      select: setOpenId,
      close: id => {
        setOpened(current => current.filter(key => key !== id));
        setOpenId(current => (current === id ? null : current));
      },
    },
    list !== null,
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: `reads` is only a trigger — a stop reads the list again at once
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async (): Promise<void> => {
      try {
        const view = await endpointsClient(TerminalsEndpoints, client).jobs({
          params: { ferretId: scope.sessionId },
          quiet: true,
        });
        if (live) {
          setList(view);
          setProblem(null);
        }
      } catch (error) {
        if (live) setProblem(error instanceof Error ? error.message : 'the jobs could not be read');
      }
      if (live) timer = setTimeout(() => void read(), pollMs);
    };
    void read();
    return () => {
      live = false;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [client, scope.sessionId, pollMs, reads]);

  if (list === null || list.jobs.length === 0) return null;
  const nowMs = now();
  return (
    <section aria-labelledby="fy-proc-group-jobs" className="fy-proc-group" data-group="jobs">
      <h3 className="fy-proc-group__heading text-meta" id="fy-proc-group-jobs">
        Background jobs
      </h3>
      {problem === null ? null : (
        <p className="fy-proc-banner text-meta" role="status">
          Showing the last answer — {problem}
        </p>
      )}
      {stopProblem === null ? null : (
        <p className="fy-proc-banner text-meta" role="alert">
          Could not stop the job — {stopProblem}
        </p>
      )}
      <ul className="fy-proc-list">
        {list.jobs.map(job => (
          <li
            className="fy-proc-job"
            data-job={job.id}
            data-state={job.state}
            data-stopped-by={job.stoppedBy?.by}
            key={job.id}
          >
            <div className="fy-proc-job__head">
              <button
                aria-expanded={openId === job.id}
                className="fy-proc-job__row"
                onClick={() => {
                  if (workspace !== null && openId === job.id) {
                    void workspace.close(`terminals.processes:${job.id}`);
                    return;
                  }
                  setOpenId(openId === job.id ? null : job.id);
                  if (workspace !== null) {
                    setOpened(current => (current.includes(job.id) ? current : [...current, job.id]));
                    workspace.select(`terminals.processes:${job.id}`);
                  }
                }}
                type="button"
              >
                <span className="fy-proc-job__name">{job.name}</span>
                <span className="fy-proc-job__state text-meta">
                  {[jobStateText(job), jobStoppedText(job)].filter(Boolean).join(' · ')}
                </span>
                <span className="fy-proc-job__age text-meta">{jobAgeText(job, nowMs)}</span>
                <span className="fy-proc-job__command text-muted">{job.command}</span>
              </button>
              {job.state === 'running' && (
                <Button
                  aria-label={`Stop job ${job.name}`}
                  className="fy-proc-job__stop min-h-[44px]"
                  data-job-stop={job.id}
                  disabled={stopping.has(job.id)}
                  onClick={() => void requestStop(job)}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  {stopping.has(job.id) ? 'Stopping…' : 'Stop'}
                </Button>
              )}
            </div>
            {openId === job.id ? (
              <JobLog
                client={client}
                job={job}
                pollMs={onScreen ? JOB_LOG_POLL_MS : JOBS_HIDDEN_POLL_MS}
                scope={scope}
              />
            ) : null}
          </li>
        ))}
      </ul>
      {closeAsk.element}
    </section>
  );
}

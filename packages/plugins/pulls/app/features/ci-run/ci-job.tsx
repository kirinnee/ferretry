/**
 * One job of a run: a header you can open, and under it its steps with their bars and logs (`ci-steps.tsx`).
 *
 * The header is a real button (`aria-expanded`); the "Logs on GitHub" link sits BESIDE it, never inside, so a tap on one
 * can never be a tap on the other.
 */
import { ExternalLink } from '@ferretry/app/ui';
import { ChevronRight } from 'lucide-react';
import type { CiJob } from '../../../contract/wire.ts';
import { durationText, STATUS_WORD } from './ci-format.ts';
import type { JobLogSource } from './ci-log.tsx';
import { STATUS_TEXT, StatusIcon } from './ci-status.tsx';
import { JobSteps } from './ci-steps.tsx';

export interface CiJobViewProps {
  readonly job: CiJob;
  readonly nowMs: number;
  /** Is the run itself live? A job and its steps only tick while it is. */
  readonly runLive: boolean;
  readonly open: boolean;
  readonly onToggle: () => void;
  /** The step number that took longest in the whole run, when it is in this job. */
  readonly slowestStep: number | undefined;
  /** What reads a log; without it the job only links to GitHub. */
  readonly logs?: JobLogSource;
  /** Its log is read when the job is drawn open; else on a press ("Show log", or a step). */
  readonly readLog?: boolean;
}

export function CiJobView({ job, nowMs, runLive, open, onToggle, slowestStep, logs, readLog = false }: CiJobViewProps) {
  const bodyId = `ci-job-${job.id}`;
  return (
    <section className="kt-panel overflow-hidden" data-ci-job={job.id} data-ci-job-status={job.status}>
      <div className="flex flex-wrap items-center gap-x-sm">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={onToggle}
          className="flex min-h-control flex-[1_1_12rem] items-center gap-1.5 bg-transparent px-control-x py-row-y text-left"
        >
          <ChevronRight
            aria-hidden="true"
            size={14}
            className={`shrink-0 text-muted transition-transform motion-reduce:transition-none ${open ? 'rotate-90' : ''}`}
          />
          <StatusIcon status={job.status} />
          <span className="min-w-0 text-ui font-medium text-fg [overflow-wrap:anywhere]">{job.name}</span>
          <span className={`shrink-0 text-meta ${STATUS_TEXT[job.status]}`}>{STATUS_WORD[job.status]}</span>
        </button>
        <span className={`mono shrink-0 pr-control-x text-cell tabular-nums sm:pr-0 ${STATUS_TEXT[job.status]}`}>
          {durationText(job, nowMs, runLive)}
          {runLive && job.live === true && <span className="ml-1 font-sans text-2xs text-accent">live</span>}
        </span>
        {job.url !== undefined && job.status !== 'queued' && (
          <ExternalLink
            href={job.url}
            className="inline-flex min-h-control shrink-0 basis-full items-center px-control-x pb-1 text-meta text-accent underline-offset-2 hover:underline sm:basis-auto sm:pb-0"
          >
            {/* One child: a flex container drops the space at the edge of each loose text run ("Logson GitHub"). */}
            <span>
              Logs<span className="sr-only"> for {job.name}</span> on GitHub
            </span>
          </ExternalLink>
        )}
        {(job.url === undefined || job.status === 'queued') && <span className="pr-control-x" />}
      </div>
      {open && (
        <div id={bodyId} className="border-t border-border-soft px-control-x py-1">
          <JobSteps job={job} logs={logs} nowMs={nowMs} readLog={readLog} runLive={runLive} slowestStep={slowestStep} />
        </div>
      )}
    </section>
  );
}

import { err, ok, type Result } from '@ferretry/std';
import {
  isFinishedPhase,
  MAX_PROJECT_JOBS,
  PROJECT_JOB_KEPT_MS,
  type ProjectJob,
  type ProjectRefusal,
  type ProjectRegistration,
} from '../../../contract/index.ts';
import type { RegistryClock } from '../../lib/ports.ts';
import type { CloneProgress } from './progress-parse.ts';

/** What a running job may say about itself: git's phase, its number for it, and its words. */
export type ReportProgress = (
  progress: Pick<CloneProgress, 'phase' | 'percent' | 'message'> | { phase: 'registering' },
) => void;

export interface JobsDeps {
  readonly clock: RegistryClock;
  readonly newId: () => string;
}

/** Why a job was not started. */
export interface JobsFull {
  readonly code: 'too_many_jobs';
  readonly message: string;
}

/**
 * The clones running in the daemon, in memory only (a restart ends them with the process). At most {@link MAX_PROJECT_JOBS}
 * are held, running or lately ended; an ended job is dropped {@link PROJECT_JOB_KEPT_MS} after it ended, judged against the
 * clock when somebody asks (no timer to leak). When the table is full the oldest ENDED job makes room; when every job is
 * still running, a new one is refused rather than a running one forgotten.
 */
export class ProjectJobs {
  private readonly jobs = new Map<string, ProjectJob>();

  constructor(private readonly deps: JobsDeps) {}

  /**
   * Starts `run` in the background and answers its job, in its first phase, at once. `run` reports progress and answers
   * the registration (or why it was refused); a throw is a failed job with a plain sentence, never an unhandled rejection.
   */
  startClone(
    run: (report: ReportProgress) => Promise<Result<ProjectRegistration, ProjectRefusal>>,
  ): Result<ProjectJob, JobsFull> {
    this.sweep();
    if (this.jobs.size >= MAX_PROJECT_JOBS && !this.dropOldestEnded())
      return err({ code: 'too_many_jobs', message: 'Too many clones are running at once. Wait for one to finish.' });
    const id = this.deps.newId();
    const first: ProjectJob = { id, kind: 'clone', phase: 'connecting', startedAt: this.deps.clock.now() };
    this.jobs.set(id, first);
    void this.drive(id, run);
    return ok(first);
  }

  /** The job as it stands now, or `undefined` for an id never started, dropped, or lost in a restart. */
  get(id: string): ProjectJob | undefined {
    this.sweep();
    return this.jobs.get(id);
  }

  private async drive(
    id: string,
    run: (report: ReportProgress) => Promise<Result<ProjectRegistration, ProjectRefusal>>,
  ): Promise<void> {
    const report: ReportProgress = progress => {
      const current = this.jobs.get(id);
      if (current === undefined || isFinishedPhase(current.phase)) return;
      // A phase never goes back: git can redraw an earlier line after a later one began, and a bar must not run backwards.
      if (rank(progress.phase) < rank(current.phase)) return;
      const { percent: _percent, message: _message, ...rest } = current;
      this.jobs.set(id, {
        ...rest,
        phase: progress.phase,
        ...('percent' in progress && progress.percent !== undefined ? { percent: progress.percent } : {}),
        ...('message' in progress && progress.message !== undefined ? { message: progress.message } : {}),
      });
    };
    try {
      const done = await run(report);
      this.end(
        id,
        done.ok
          ? { phase: 'done', project: done.value }
          : { phase: 'failed', message: done.error.message, refusal: done.error },
      );
    } catch {
      // The sentence is ours: whatever threw may carry the address (and its credentials).
      this.end(id, { phase: 'failed', message: 'The clone could not be completed.' });
    }
  }

  private end(
    id: string,
    result: Pick<ProjectJob, 'phase'> & Partial<Pick<ProjectJob, 'project' | 'message' | 'refusal'>>,
  ): void {
    const current = this.jobs.get(id);
    if (current === undefined) return;
    const { percent: _percent, message: _message, ...rest } = current;
    this.jobs.set(id, { ...rest, ...result, endedAt: this.deps.clock.now() });
  }

  private sweep(): void {
    const now = Date.parse(this.deps.clock.now());
    for (const [id, job] of this.jobs)
      if (job.endedAt !== undefined && now - Date.parse(job.endedAt) >= PROJECT_JOB_KEPT_MS) this.jobs.delete(id);
  }

  private dropOldestEnded(): boolean {
    const ended = [...this.jobs.values()]
      .filter(job => job.endedAt !== undefined)
      .sort((a, b) => Date.parse(a.endedAt ?? '') - Date.parse(b.endedAt ?? ''))[0];
    if (ended === undefined) return false;
    this.jobs.delete(ended.id);
    return true;
  }
}

const ORDER = ['connecting', 'receiving', 'resolving', 'checkout', 'registering', 'done', 'failed'] as const;
const rank = (phase: (typeof ORDER)[number]): number => ORDER.indexOf(phase);

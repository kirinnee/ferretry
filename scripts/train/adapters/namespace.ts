/** `NamespacePort`: the paid runners are full when a queued `nscloud-*` job has waited longer than the config says. */
import type { NamespacePort } from '../ports.ts';
import type { GhApi } from './api.ts';

interface Job {
  readonly status: string;
  readonly labels: readonly string[];
  readonly created_at: string;
}

export class NamespaceAdapter implements NamespacePort {
  constructor(
    private readonly repo: string,
    private readonly api: GhApi,
    private readonly now: () => Date,
  ) {}

  async oldestQueuedMinutes(): Promise<number> {
    const runs = (await this.api.get(`repos/${this.repo}/actions/runs?status=queued&per_page=30`)) as {
      workflow_runs: { id: number }[];
    };
    let oldest = 0;
    for (const run of runs.workflow_runs) {
      const jobs = (await this.api.get(`repos/${this.repo}/actions/runs/${run.id}/jobs?per_page=100`)) as {
        jobs: Job[];
      };
      for (const job of jobs.jobs)
        if (job.status === 'queued' && job.labels.some(label => label.startsWith('nscloud')))
          oldest = Math.max(oldest, (this.now().getTime() - new Date(job.created_at).getTime()) / 60_000);
    }
    return oldest;
  }
}

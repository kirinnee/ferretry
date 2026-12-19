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
    let oldest = 0;
    for (const status of ['queued', 'in_progress']) {
      for (let page = 1; ; page++) {
        const runs = (await this.api.get(
          `repos/${this.repo}/actions/runs?status=${status}&per_page=100&page=${page}`,
        )) as {
          workflow_runs: { id: number }[];
        };
        for (const run of runs.workflow_runs) {
          for (let jobPage = 1; ; jobPage++) {
            const jobs = (await this.api.get(
              `repos/${this.repo}/actions/runs/${run.id}/jobs?per_page=100&page=${jobPage}`,
            )) as {
              jobs: Job[];
            };
            for (const job of jobs.jobs)
              if (job.status === 'queued' && job.labels.some(label => label.startsWith('nscloud')))
                oldest = Math.max(oldest, (this.now().getTime() - new Date(job.created_at).getTime()) / 60_000);
            if (jobs.jobs.length < 100) break;
          }
        }
        if (runs.workflow_runs.length < 100) break;
      }
    }
    return oldest;
  }
}

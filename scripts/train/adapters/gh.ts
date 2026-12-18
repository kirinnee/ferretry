/** `GhPort` over `gh api`: one paged GraphQL read per tick, conditional REST reads, serial paced writes. */
import { failureReport, type RawJob, vcpuMinutes } from './ci-report.ts';
import type { FailureReport } from '../lib/attribution.ts';
import type { TrainConfig } from '../lib/config.ts';
import { trainNumberOf } from '../lib/manifest.ts';
import type { ReportInput, RunRecord } from '../lib/report.ts';
import { parseManifest } from '../lib/manifest.ts';
import {
  CONTEXT,
  type CiStatus,
  LABEL,
  type PrInfo,
  type PrStateInfo,
  type Snapshot,
  type TrainPrInfo,
} from '../lib/types.ts';
import type { GhPort, OpenTrainPr } from '../ports.ts';
import type { GhApi } from './api.ts';

const PAGE = 100;
const MAX_PAGES = 30;

const SNAPSHOT_QUERY = `
query($owner: String!, $name: String!, $after: String) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: ${PAGE}, after: $after, orderBy: { field: CREATED_AT, direction: ASC }) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number title body url isDraft createdAt headRefName headRefOid baseRefName
        labels(first: 30) { nodes { name } }
        timelineItems(itemTypes: [LABELED_EVENT], last: 40) { nodes { ... on LabeledEvent { createdAt label { name } } } }
        commits(last: 1) { nodes { commit { oid message committedDate status { contexts { context state createdAt targetUrl } } } } }
      }
    }
  }
}`;

interface GqlPr {
  number: number;
  title: string;
  body: string;
  url: string;
  isDraft: boolean;
  createdAt: string;
  headRefName: string;
  headRefOid: string;
  baseRefName: string;
  labels: { nodes: { name: string }[] };
  timelineItems: { nodes: { createdAt?: string; label?: { name: string } }[] };
  commits: {
    nodes: {
      commit: {
        oid: string;
        message: string;
        committedDate: string;
        status: { contexts: { context: string; state: string; createdAt: string; targetUrl?: string }[] } | null;
      };
    }[];
  };
}

const statusOf = (pr: GqlPr, context: string): CiStatus => {
  const found = pr.commits.nodes[0]?.commit.status?.contexts.find(c => c.context === context);
  if (found === undefined) return { state: 'none' };
  const state =
    found.state === 'SUCCESS'
      ? 'success'
      : found.state === 'FAILURE' || found.state === 'ERROR'
        ? 'failure'
        : 'pending';
  return { state, at: found.createdAt, ...(found.targetUrl === undefined ? {} : { url: found.targetUrl }) };
};

function toInfo(pr: GqlPr): PrInfo {
  const labels = pr.labels.nodes.map(l => l.name);
  const readyEvents = pr.timelineItems.nodes.filter(
    item => item.label?.name === LABEL.ready && item.createdAt !== undefined,
  );
  const readyAt = readyEvents.at(-1)?.createdAt;
  return {
    number: pr.number,
    title: pr.title,
    body: pr.body,
    headRef: pr.headRefName,
    headSha: pr.headRefOid,
    baseRef: pr.baseRefName,
    labels,
    draft: pr.isDraft,
    createdAt: pr.createdAt,
    ...(readyAt === undefined ? {} : { readyAt }),
    readyCi: statusOf(pr, CONTEXT.ready),
    url: pr.url,
  };
}

export class GhAdapter implements GhPort {
  private readonly owner: string;
  private readonly name: string;

  constructor(
    private readonly config: TrainConfig,
    private readonly api: GhApi,
  ) {
    [this.owner = '', this.name = ''] = config.repo.split('/');
  }

  private path(rest: string): string {
    return `repos/${this.config.repo}/${rest}`;
  }

  async snapshot(): Promise<Snapshot> {
    const prs: PrInfo[] = [];
    const trains: TrainPrInfo[] = [];
    let after: string | null = null;
    let viewer = '';
    for (let page = 0; page < MAX_PAGES; page++) {
      const data: {
        viewer: { login: string };
        repository: { pullRequests: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: GqlPr[] } };
      } = await this.api.graphql(SNAPSHOT_QUERY, { owner: this.owner, name: this.name, after });
      viewer = data.viewer.login;
      for (const pr of data.repository.pullRequests.nodes) {
        const info = toInfo(pr);
        if (trainNumberOf(pr.headRefName) === undefined) prs.push(info);
        else {
          const commit = pr.commits.nodes[0]?.commit;
          trains.push({
            ...info,
            fullCi: statusOf(pr, CONTEXT.full),
            trainCi: statusOf(pr, CONTEXT.train),
            headMessage: commit?.message ?? '',
            headAt: commit?.committedDate ?? pr.createdAt,
          });
        }
      }
      const { hasNextPage, endCursor } = data.repository.pullRequests.pageInfo;
      if (!hasNextPage) return { viewer, prs, trains };
      after = endCursor;
    }
    throw new Error(`more than ${MAX_PAGES * PAGE} open pull requests: refusing to act on a truncated list`);
  }

  async prStates(numbers: readonly number[]): Promise<readonly PrStateInfo[]> {
    const out: PrStateInfo[] = [];
    for (let i = 0; i < numbers.length; i += 50) {
      const chunk = numbers.slice(i, i + 50);
      const fields = chunk
        .map(n => `p${n}: pullRequest(number: ${n}) { number state mergedAt closedAt mergeCommit { oid } }`)
        .join('\n');
      const data: {
        repository: Record<
          string,
          {
            number: number;
            state: 'OPEN' | 'MERGED' | 'CLOSED';
            mergedAt: string | null;
            closedAt: string | null;
            mergeCommit: { oid: string } | null;
          } | null
        >;
      } = await this.api.graphql(
        `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${fields} } }`,
        { owner: this.owner, name: this.name },
      );
      for (const pr of Object.values(data.repository))
        if (pr !== null)
          out.push({
            number: pr.number,
            state: pr.state,
            ...(pr.mergedAt === null ? {} : { mergedAt: pr.mergedAt }),
            ...(pr.closedAt === null ? {} : { closedAt: pr.closedAt }),
            ...(pr.mergeCommit === null ? {} : { mergeCommit: pr.mergeCommit.oid }),
          });
    }
    return out;
  }

  async highestTrainNumber(): Promise<number> {
    const data: { search: { nodes: { headRefName?: string }[] } } = await this.api.graphql(
      'query($q: String!) { search(query: $q, type: ISSUE, first: 20) { nodes { ... on PullRequest { headRefName } } } }',
      { q: `repo:${this.config.repo} is:pr head:train/ sort:created-desc` },
    );
    return Math.max(0, ...data.search.nodes.map(node => trainNumberOf(node.headRefName ?? '') ?? 0));
  }

  private async runsFor(
    headSha: string,
  ): Promise<
    { id: number; html_url: string; conclusion: string | null; status: string; name: string; run_attempt: number }[]
  > {
    const data = (await this.api.get(this.path(`actions/runs?head_sha=${headSha}&per_page=30`), {
      conditional: true,
    })) as {
      workflow_runs: {
        id: number;
        html_url: string;
        conclusion: string | null;
        status: string;
        name: string;
        run_attempt: number;
      }[];
    };
    return data.workflow_runs;
  }

  private async jobsOf(runId: number): Promise<RawJob[]> {
    const data = (await this.api.get(this.path(`actions/runs/${runId}/jobs?filter=latest&per_page=100`))) as {
      jobs: {
        id: number;
        name: string;
        conclusion: string | null;
        started_at?: string;
        completed_at?: string;
        labels: string[];
        steps?: { conclusion: string | null }[];
      }[];
    };
    return data.jobs.map(job => ({
      id: job.id,
      name: job.name,
      conclusion: job.conclusion,
      labels: job.labels,
      steps: job.steps ?? [],
      ...(job.started_at === undefined ? {} : { startedAt: job.started_at }),
      ...(job.completed_at === undefined ? {} : { completedAt: job.completed_at }),
    }));
  }

  async failureReport(headSha: string): Promise<FailureReport | undefined> {
    const run = (await this.runsFor(headSha)).find(r => r.status === 'completed' && r.conclusion === 'failure');
    if (run === undefined) return undefined;
    const jobs = await this.jobsOf(run.id);
    const logs = new Map<number, string>();
    for (const job of jobs)
      if (job.conclusion === 'failure' && /unit|integration|static|format|typecheck/iu.test(job.name))
        logs.set(job.id, await this.api.getText(this.path(`actions/jobs/${job.id}/logs`)));
    return failureReport({ id: run.id, url: run.html_url }, jobs, logs);
  }

  async vcpuMinutes(headSha: string): Promise<number | undefined> {
    const runs = await this.runsFor(headSha);
    if (runs.length === 0) return undefined;
    let total = 0;
    for (const run of runs) total += vcpuMinutes(await this.jobsOf(run.id));
    return total;
  }

  async rerunFailedJobs(runId: number): Promise<void> {
    await this.api.write('POST', this.path(`actions/runs/${runId}/rerun-failed-jobs`));
  }

  async dispatchBisect(input: {
    readonly ref: string;
    readonly files: readonly string[];
    readonly tier: string;
  }): Promise<number> {
    const since = Date.now() - 5_000;
    const workflow = this.config.workflows.bisect;
    await this.api.write('POST', this.path(`actions/workflows/${workflow}/dispatches`), {
      ref: this.config.base,
      inputs: { ref: input.ref, files: input.files.join('\n'), tier: input.tier },
    });
    for (let attempt = 0; attempt < 8; attempt++) {
      await Bun.sleep(2_000);
      const data = (await this.api.get(
        this.path(`actions/workflows/${workflow}/runs?event=workflow_dispatch&per_page=10`),
      )) as { workflow_runs: { id: number; created_at: string }[] };
      const run = data.workflow_runs.find(r => new Date(r.created_at).getTime() >= since);
      if (run !== undefined) return run.id;
    }
    throw new Error(`dispatched ${workflow} but no run appeared`);
  }

  async bisectResult(runId: number): Promise<'running' | 'red' | 'green' | 'infra'> {
    const run = (await this.api.get(this.path(`actions/runs/${runId}`))) as {
      status: string;
      conclusion: string | null;
    };
    if (run.status !== 'completed') return 'running';
    if (run.conclusion === 'success') return 'green';
    if (run.conclusion === 'cancelled' || run.conclusion === 'timed_out') return 'infra';
    const failed = (await this.jobsOf(runId)).filter(job => job.conclusion === 'failure');
    return failed.length > 0 && failed.every(job => job.steps.every(step => step.conclusion !== 'failure'))
      ? 'infra'
      : 'red';
  }

  async openTrainPr(input: OpenTrainPr): Promise<{ readonly number: number; readonly url: string }> {
    const pr = (await this.api.write('POST', this.path('pulls'), {
      title: input.title,
      head: input.branch,
      base: input.base,
      body: input.body,
    })) as { number: number; html_url: string };
    await this.api.write('POST', this.path(`issues/${pr.number}/labels`), { labels: input.labels });
    return { number: pr.number, url: pr.html_url };
  }

  async editPr(
    number: number,
    edit: { readonly base?: string; readonly body?: string; readonly title?: string },
  ): Promise<void> {
    await this.api.write('PATCH', this.path(`pulls/${number}`), edit);
  }

  async closePr(number: number): Promise<void> {
    await this.api.write('PATCH', this.path(`pulls/${number}`), { state: 'closed' });
  }

  async comment(number: number, body: string): Promise<void> {
    await this.api.write('POST', this.path(`issues/${number}/comments`), { body });
  }

  async addLabels(number: number, labels: readonly string[]): Promise<void> {
    await this.api.write('POST', this.path(`issues/${number}/labels`), { labels });
  }

  async removeLabels(number: number, labels: readonly string[]): Promise<void> {
    for (const label of labels)
      await this.api.write('DELETE', this.path(`issues/${number}/labels/${encodeURIComponent(label)}`));
  }

  async mergePr(number: number, input: { readonly matchHead: string; readonly subject: string }): Promise<void> {
    await this.api.write('PUT', this.path(`pulls/${number}/merge`), {
      merge_method: 'merge',
      sha: input.matchHead,
      commit_title: input.subject,
    });
  }

  /** From GitHub, not the cache: train PRs closed in the window, their manifests, their runs, their members' ready→merged. */
  async reportData(days: number): Promise<ReportInput> {
    const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
    const data: {
      search: {
        nodes: {
          number: number;
          headRefName: string;
          state: string;
          commits: { nodes: { commit: { oid: string; message: string } }[] };
        }[];
      };
    } = await this.api.graphql(
      `query($q: String!) { search(query: $q, type: ISSUE, first: 100) { nodes { ... on PullRequest { number headRefName state commits(first: 100) { nodes { commit { oid message } } } } } } }`,
      { q: `repo:${this.config.repo} is:pr head:train/ created:>=${since}` },
    );
    const trains: ReportInput['trains'][number][] = [];
    const memberNumbers = new Set<number>();
    for (const pr of data.search.nodes) {
      const manifests = pr.commits.nodes
        .map(node => parseManifest(node.commit.message))
        .filter((m): m is NonNullable<typeof m> => m !== undefined);
      const first = manifests[0];
      const last = manifests.at(-1);
      if (first === undefined || last === undefined) continue;
      const head = pr.commits.nodes.at(-1)?.commit.oid ?? '';
      const runs: RunRecord[] = [];
      for (const run of await this.runsFor(head)) {
        const jobs = await this.jobsOf(run.id);
        runs.push({
          id: run.id,
          kind: 'full',
          attempt: run.run_attempt,
          conclusion:
            run.conclusion === 'success'
              ? 'success'
              : run.conclusion === 'failure'
                ? 'failure'
                : run.conclusion === 'cancelled'
                  ? 'cancelled'
                  : 'other',
          vcpuMinutes: vcpuMinutes(jobs),
        });
      }
      for (const m of first.members) memberNumbers.add(m.pr);
      trains.push({
        n: first.n,
        landed: pr.state === 'MERGED',
        firstMembers: first.members.map(m => m.pr),
        lastMembers: last.members.map(m => m.pr),
        runs,
        baseRed: false,
      });
    }
    const states = await this.prStates([...memberNumbers]);
    const members: ReportInput['members'][number][] = [];
    for (let i = 0; i < states.length; i += 25) {
      const chunk = states.slice(i, i + 25);
      const fields = chunk
        .map(
          s =>
            `p${s.number}: pullRequest(number: ${s.number}) { number timelineItems(itemTypes: [LABELED_EVENT], last: 40) { nodes { ... on LabeledEvent { createdAt label { name } } } } }`,
        )
        .join('\n');
      const res: {
        repository: Record<
          string,
          { number: number; timelineItems: { nodes: { createdAt?: string; label?: { name: string } }[] } }
        >;
      } = await this.api.graphql(
        `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${fields} } }`,
        { owner: this.owner, name: this.name },
      );
      for (const state of chunk) {
        const readyAt = res.repository[`p${state.number}`]?.timelineItems.nodes
          .filter(item => item.label?.name === LABEL.ready)
          .at(-1)?.createdAt;
        if (readyAt !== undefined)
          members.push({
            pr: state.number,
            readyAt,
            ...(state.mergedAt === undefined ? {} : { mergedAt: state.mergedAt }),
          });
      }
    }
    return { trains, members };
  }
}

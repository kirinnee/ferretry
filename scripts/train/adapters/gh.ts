/** `GhPort` over `gh api`: one paged GraphQL read per tick, conditional REST reads, serial paced writes. */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Sleeper } from './api.ts';
import type { Runner } from './runner.ts';
import { failureReport, jobKind, type RawJob, vcpuMinutes } from './ci-report.ts';
import type { FailureReport } from '../lib/attribution.ts';
import type { TrainConfig } from '../lib/config.ts';
import { type ProbeResult, type ProbeVerdict, parseProbeResult, readProbe, runNameHasLabel } from '../lib/probe.ts';
import { type Manifest, trainNumberOf } from '../lib/manifest.ts';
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
        number title body url isDraft createdAt headRefName headRefOid baseRefName headRepository { nameWithOwner }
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
  headRepository: { nameWithOwner: string } | null;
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
    private readonly runner: Runner,
    private readonly time: Sleeper,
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
        else if (pr.baseRefName === this.config.base && pr.headRepository?.nameWithOwner === this.config.repo) {
          const commit = pr.commits.nodes[0]?.commit;
          trains.push({
            ...info,
            headRepository: pr.headRepository.nameWithOwner,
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

  private async jobsOf(runId: number, attempt?: number): Promise<RawJob[]> {
    const suffix =
      attempt === undefined ? '/jobs?filter=latest&per_page=100' : `/attempts/${attempt}/jobs?per_page=100`;
    const data = (await this.api.get(this.path(`actions/runs/${runId}${suffix}`))) as {
      jobs: {
        id: number;
        name: string;
        conclusion: string | null;
        started_at?: string;
        completed_at?: string;
        labels: string[];
        steps?: { name?: string; conclusion: string | null }[];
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

  async failureReport(
    headSha: string,
    verdict: CiStatus,
    after?: { readonly id: number; readonly attempt: number },
  ): Promise<FailureReport | undefined> {
    // A SHA can have several failed workflows and repeated full runs. Only the run that posted Train CI is evidence.
    const prefix = `https://github.com/${this.config.repo}/actions/runs/`;
    if (verdict.url === undefined || !verdict.url.startsWith(prefix)) return undefined;
    const id = /^(\d+)(?:\/attempts\/\d+)?\/?$/u.exec(verdict.url.slice(prefix.length))?.[1];
    if (id === undefined) return undefined;
    const run = (await this.api.get(this.path(`actions/runs/${id}`), { conditional: true })) as {
      id: number;
      html_url: string;
      head_sha: string;
      status: string;
      conclusion: string | null;
      run_attempt: number;
    };
    if (run.head_sha !== headSha || run.status !== 'completed' || run.conclusion !== 'failure') return undefined;
    if (after !== undefined && run.id === after.id && run.run_attempt <= after.attempt) return undefined;
    const jobs = await this.jobsOf(run.id, run.run_attempt);
    const logs = new Map<number, string>();
    for (const job of jobs)
      if (job.conclusion === 'failure' && jobKind(job.name) !== 'other')
        logs.set(job.id, await this.api.getText(this.path(`actions/jobs/${job.id}/logs`)));
    return { ...failureReport({ id: run.id, url: run.html_url }, jobs, logs), attempt: run.run_attempt };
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
    readonly label: string;
  }): Promise<number> {
    const workflow = this.config.workflows.bisect;
    const runs = this.path(`actions/workflows/${workflow}/runs?event=workflow_dispatch&per_page=30`);
    // A label names one dispatch for good (train, prefix, tier, attempt): a run that already carries it IS this
    // dispatch, started by an earlier tick that died before it could record it. It is never started a second time.
    const earlier = await this.runWithLabel(runs, input.label);
    if (earlier !== undefined) return earlier;
    const answer = (await this.api.write('POST', this.path(`actions/workflows/${workflow}/dispatches`), {
      ref: this.config.base,
      inputs: { ref: input.ref, files: input.files.join('\n'), tier: input.tier, label: input.label },
      return_run_details: true,
    })) as { workflow_run_id?: unknown } | undefined;
    // GitHub answers with the run it created. Where it does not, the run is found by the label it echoes in its name.
    if (typeof answer?.workflow_run_id === 'number') return answer.workflow_run_id;
    for (let attempt = 0; attempt < 8; attempt++) {
      await this.time.sleep(2_000);
      const found = await this.runWithLabel(runs, input.label);
      if (found !== undefined) return found;
    }
    throw new Error(`dispatched ${workflow} (${input.label}) but no run carrying that label appeared`);
  }

  private async runWithLabel(path: string, label: string): Promise<number | undefined> {
    const data = (await this.api.get(path)) as {
      workflow_runs: { id: number; name?: string; display_title?: string }[];
    };
    return data.workflow_runs.find(run => runNameHasLabel(run.display_title ?? run.name ?? '', label))?.id;
  }

  async bisectResult(runId: number, files: readonly string[], sha: string): Promise<ProbeVerdict> {
    const run = (await this.api.get(this.path(`actions/runs/${runId}`))) as {
      status: string;
      conclusion: string | null;
    };
    if (run.status !== 'completed') return 'running';
    return readProbe(run, await this.probeResult(runId), files, sha);
  }

  /** `result.json` of the `train-bisect-result` artifact of a run; undefined when there is none or it is not readable. */
  private async probeResult(runId: number): Promise<ProbeResult | undefined> {
    const list = (await this.api.get(this.path(`actions/runs/${runId}/artifacts?name=train-bisect-result`))) as {
      artifacts: { name: string; expired: boolean }[];
    };
    if (!list.artifacts.some(artifact => artifact.name === 'train-bisect-result' && !artifact.expired))
      return undefined;
    const dir = mkdtempSync(join(tmpdir(), 'fy-train-probe-'));
    try {
      const done = await this.runner.run([
        'gh',
        'run',
        'download',
        String(runId),
        '--repo',
        this.config.repo,
        '--name',
        'train-bisect-result',
        '--dir',
        dir,
      ]);
      const file = join(dir, 'result.json');
      return done.status === 0 && existsSync(file) ? parseProbeResult(readFileSync(file, 'utf8')) : undefined;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  async findTrainPr(input: OpenTrainPr): Promise<{ readonly number: number; readonly url: string } | undefined> {
    const owner = this.config.repo.split('/')[0];
    const prs = (await this.api.get(
      this.path(`pulls?state=all&head=${encodeURIComponent(`${owner}:${input.branch}`)}&per_page=100`),
    )) as {
      number: number;
      html_url: string;
      state: string;
      head: { sha: string; repo: { full_name: string } | null };
      base: { ref: string };
    }[];
    if (prs.length === 0) return undefined;
    const pr = prs[0];
    if (
      prs.length !== 1 ||
      pr === undefined ||
      pr.state !== 'open' ||
      pr.head.sha !== input.headSha ||
      pr.head.repo?.full_name !== this.config.repo ||
      pr.base.ref !== input.base
    )
      throw new Error(`uncertain opening of ${input.branch}: existing PR is closed or changed; refusing to recreate`);
    return { number: pr.number, url: pr.html_url };
  }

  async openTrainPr(input: OpenTrainPr): Promise<{ readonly number: number; readonly url: string }> {
    const pr = (await this.api.write('POST', this.path('pulls'), {
      title: input.title,
      head: input.branch,
      base: input.base,
      body: input.body,
    })) as { number: number; html_url: string };
    // Labeling is a separate recoverable step after the caller records the PR. Opening train/* starts full CI once.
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

  async mergePr(
    number: number,
    input: {
      readonly matchHead: string;
      readonly matchBase: string;
      readonly manifest: Manifest;
      readonly subject: string;
    },
  ): Promise<void> {
    const pr = (await this.api.get(this.path(`pulls/${number}`))) as {
      state: string;
      base: { ref: string; sha: string };
      head: { ref: string; sha: string; repo: { full_name: string } | null };
    };
    if (
      pr.state !== 'open' ||
      pr.base.ref !== this.config.base ||
      pr.base.sha !== input.matchBase ||
      pr.head.sha !== input.matchHead ||
      pr.head.repo?.full_name !== this.config.repo ||
      trainNumberOf(pr.head.ref) !== input.manifest.n
    )
      throw new Error('train target or head changed: refusing to merge');
    const commit = (await this.api.get(this.path(`git/commits/${input.matchHead}`))) as { message: string };
    if (JSON.stringify(parseManifest(commit.message)) !== JSON.stringify(input.manifest))
      throw new Error('train manifest changed: refusing to merge');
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

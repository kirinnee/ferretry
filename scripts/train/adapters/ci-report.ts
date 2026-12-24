/**
 * Turns GitHub's job list and job logs into a `FailureReport`: which jobs failed, whether each lost its runner, and
 * which test files failed in it. Pure; `gh.ts` does the reads.
 *
 * A job's kind comes from its name (`Unit Tests`, `Integration Tests`, `Static Checks`). Failing test files come from the
 * two shapes the logs have: `parallel.sh`'s live `❌ <part> <secs>s … <file>` line, and Bun's own file header followed by
 * a `(fail)` line.
 */
import groupsConfig from '../../../config/test-groups.json' with { type: 'json' };
import type { FailedJob, FailureReport, JobConclusion } from '../lib/attribution.ts';

export interface RawJob {
  readonly id: number;
  readonly name: string;
  readonly conclusion: string | null;
  readonly startedAt?: string;
  readonly completedAt?: string;
  readonly labels: readonly string[];
  readonly steps: readonly { readonly name?: string; readonly conclusion: string | null }[];
}

const CONCLUSIONS = new Set(['failure', 'cancelled', 'timed_out', 'startup_failure', 'action_required', 'stale']);
// eslint-disable-next-line no-control-regex -- an ANSI colour escape is exactly what this strips
const ANSI = /\u001b\[[0-9;]*m/gu;
const STAMP = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z /u;
const FILE_HEADER = /([^\s:]+\.test\.[cm]?[jt]sx?):$/u;
const LIVE_FAIL = /^❌ \S+ .*?(packages\/\S+\.test\.[cm]?[jt]sx?)/u;
const GATE_FILE = /((?:packages|scripts|config|\.github|docs)\/[\w./@-]+\.[\w]+)(?::\d+)?/gu;

export function jobKind(name: string): FailedJob['kind'] {
  if (/integration/iu.test(name)) return 'int';
  if (/unit|quick checks/iu.test(name)) return 'unit';
  if (/static|format|typecheck|lint|gate/iu.test(name)) return 'gate';
  return 'other';
}

/** The test files that failed in a job log. */
export function failedTestFiles(log: string): string[] {
  const files = new Set<string>();
  let current: string | undefined;
  for (const raw of log.split(/\r?\n/u)) {
    const line = raw.replace(STAMP, '').replace(ANSI, '').trim();
    const live = LIVE_FAIL.exec(line);
    if (live !== null) files.add(live[1] as string);
    const header = FILE_HEADER.exec(line);
    if (header !== null) current = header[1];
    else if (line.startsWith('(fail)') && current !== undefined) files.add(current);
  }
  return [...files].sort();
}

/** The files a gate (Static Checks) names in its log: any repo path on an error line. */
export function gateFiles(log: string): string[] {
  const files = new Set<string>();
  for (const raw of log.split(/\r?\n/u)) {
    const line = raw.replace(STAMP, '').replace(ANSI, '');
    if (!/(error|❌|fail)/iu.test(line)) continue;
    for (const match of line.matchAll(GATE_FILE)) files.add(match[1] as string);
  }
  return [...files].sort();
}

/** A job that failed with no step failing lost its runner (the shutdown signal, the lost connection). */
export const runnerLost = (job: RawJob): boolean =>
  job.conclusion === 'failure' && job.steps.every(step => step.conclusion !== 'failure');

/** `nscloud-ubuntu-22.04-amd64-8x16` → 8. Anything else is counted as 2. */
export function vcpuOf(labels: readonly string[]): number {
  for (const label of labels) {
    const match = /(\d+)x\d+/u.exec(label);
    if (match !== null) return Number(match[1]);
  }
  return 2;
}

export function vcpuMinutes(jobs: readonly RawJob[]): number {
  return jobs.reduce((sum, job) => {
    if (job.startedAt === undefined || job.completedAt === undefined) return sum;
    const minutes = (new Date(job.completedAt).getTime() - new Date(job.startedAt).getTime()) / 60_000;
    return sum + Math.max(0, minutes) * vcpuOf(job.labels);
  }, 0);
}

const LEDGER_STEP = 'Judge every group (ledger, guarantees, parity ticks)';
/** The strict Appendix D count, a last step of the integration judge (it was the job `Strict Guarantees`): it reads the same missing coverage. */
const STRICT_STEP = 'Count the kept rows without a passing id-named test';
const VERDICT_STEP = 'Fail when a part failed';
const MISSING_ARTIFACT = /No coverage artifact found at \S*?([^/\s]+)\/lcov\.info/u;

/** The integration part (a, b) each integration group runs in: `config/test-groups.json`, the one owner of the split. */
const partOf = new Map<string, string>(groupsConfig.int.map(group => [group.name, group.job]));

/**
 * Whether a failed job is only a consequence of a lost shard. The Integration Tests judge qualifies when its only failed
 * steps are the dependency verdict and a ledger step whose log reports nothing but missing coverage of groups from a lost
 * part; Strict Guarantees qualifies because it reads the same missing coverage. A real ledger or guarantee miss with
 * every part green never reaches here (no lost shard), so it stays independent.
 */
function isSecondaryOfLostShard(
  job: RawJob,
  log: string,
  failedSteps: readonly { readonly name?: string }[],
  lostParts: ReadonlySet<string | undefined>,
): boolean {
  if (job.name === 'Strict Guarantees') return true;
  if (job.name !== 'Integration Tests' || failedSteps.length === 0) return false;
  if (!failedSteps.every(step => step.name === VERDICT_STEP || step.name === LEDGER_STEP || step.name === STRICT_STEP))
    return false;
  if (!failedSteps.some(step => step.name === LEDGER_STEP)) return true;
  const missing = [...log.split(/\r?\n/u)]
    .filter(line => line.includes('❌'))
    .map(line => line.replace(ANSI, ''))
    .filter(line => !line.includes('an integration part ended'));
  return (
    missing.length > 0 &&
    missing.every(line => {
      const group = MISSING_ARTIFACT.exec(line)?.[1];
      return group !== undefined && lostParts.has(partOf.get(group));
    })
  );
}

export function failureReport(
  run: { readonly id: number; readonly url: string },
  jobs: readonly RawJob[],
  logs: ReadonlyMap<number, string>,
): FailureReport {
  const failed: FailedJob[] = [];
  // A shard that timed out, was cancelled or lost its runner while no job names a failing file: the jobs that read its
  // missing output fail as a consequence, not on their own account.
  const lostShards = jobs.filter(
    job =>
      /^Integration Shards\b/u.test(job.name) &&
      (job.conclusion === 'timed_out' || job.conclusion === 'cancelled' || runnerLost(job)),
  );
  const lostParts = new Set(
    lostShards.map(job => /\(([^)]+)\)/u.exec(job.name)?.[1]).filter(part => part !== undefined),
  );
  const anyFile = jobs.some(job => failedTestFiles(logs.get(job.id) ?? '').length > 0);
  const shardLostWithoutFiles = lostShards.length > 0 && !anyFile;
  for (const job of jobs) {
    // Verdicts deliberately fail after a dependency times out. They supply no independent failure evidence.
    if (/^(?:Full|Train|Ready) CI(?: Pending)?$/iu.test(job.name)) continue;
    if (job.conclusion === null || !CONCLUSIONS.has(job.conclusion)) continue;
    const kind = jobKind(job.name);
    const log = logs.get(job.id) ?? '';
    const failedSteps = job.steps.filter(step => step.conclusion === 'failure');
    // The integration judge also runs real ledger/guarantee checks. Its explicit dependency-verdict step alone may be
    // discounted, and only when a shard actually failed. A ledger/setup failure remains independent evidence.
    const verdictOnly =
      job.name === 'Integration Tests' &&
      failedTestFiles(log).length === 0 &&
      jobs.some(
        upstream => /^Integration Shards\b/u.test(upstream.name) && CONCLUSIONS.has(upstream.conclusion ?? ''),
      ) &&
      failedSteps.length > 0 &&
      failedSteps.every(step => step.name === VERDICT_STEP);
    const secondary =
      verdictOnly || (shardLostWithoutFiles && isSecondaryOfLostShard(job, log, failedSteps, lostParts));
    failed.push({
      name: job.name,
      conclusion: job.conclusion as JobConclusion,
      kind,
      files: kind === 'unit' || kind === 'int' ? failedTestFiles(log) : kind === 'gate' ? gateFiles(log) : [],
      runnerLost: runnerLost(job),
      ...(secondary ? { secondary: true } : {}),
    });
  }
  return { runId: run.id, url: run.url, jobs: failed, vcpuMinutes: vcpuMinutes(jobs) };
}

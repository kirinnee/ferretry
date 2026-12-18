/**
 * Turns GitHub's job list and job logs into a `FailureReport`: which jobs failed, whether each lost its runner, and
 * which test files failed in it. Pure; `gh.ts` does the reads.
 *
 * A job's kind comes from its name (`Unit Tests`, `Integration Tests`, `Static Checks`). Failing test files come from the
 * two shapes the logs have: `parallel.sh`'s live `❌ <part> <secs>s … <file>` line, and Bun's own file header followed by
 * a `(fail)` line.
 */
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

export function failureReport(
  run: { readonly id: number; readonly url: string },
  jobs: readonly RawJob[],
  logs: ReadonlyMap<number, string>,
): FailureReport {
  const failed: FailedJob[] = [];
  for (const job of jobs) {
    // Verdicts deliberately fail after a dependency times out. They supply no independent failure evidence.
    if (/^(?:Full|Train|Ready) CI(?: Pending)?$/iu.test(job.name)) continue;
    if (job.conclusion === null || !CONCLUSIONS.has(job.conclusion)) continue;
    const kind = jobKind(job.name);
    const log = logs.get(job.id) ?? '';
    const failedSteps = job.steps.filter(step => step.conclusion === 'failure');
    // The integration judge also runs real ledger/guarantee checks. Only its explicit dependency-verdict step may
    // be discounted, and only when a shard actually failed. A ledger/setup failure remains independent evidence.
    const secondary =
      job.name === 'Integration Tests' &&
      failedTestFiles(log).length === 0 &&
      jobs.some(
        upstream => /^Integration Shards\b/u.test(upstream.name) && CONCLUSIONS.has(upstream.conclusion ?? ''),
      ) &&
      failedSteps.length > 0 &&
      failedSteps.every(step => step.name === 'Fail when a part failed');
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

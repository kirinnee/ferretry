/**
 * What a targeted-re-run probe (`.github/workflows/train-bisect.yaml`) says, and what the cutter may conclude from it.
 *
 * A run's CONCLUSION is not an answer. A file a member ADDED is absent on the bare base (the base is not red), and it reports a
 * file whose tests were all skipped as `skipped` (no evidence: not a pass). The answer is `result.json`, per file
 * `pass | fail | skipped | absent | unobserved`; this reads it. Pure and total: a run and a result in, a verdict out.
 *
 *   running      the run has not finished: wait
 *   red          a named file failed here: a reproduced failure (the only thing that moves a search toward a culprit)
 *   green        every named file passed or does not exist in this tree yet; nothing reproduced
 *   infra        no usable evidence because the run died (cancelled, timed out, no result, the process crashed, a
 *                result for another commit): run it again, a bounded number of times
 *   unobserved   a named file ran no test (all skipped), or the result does not mention it: run it again, bounded;
 *                never a pass, so the search does not advance on it
 */
import { createHash } from 'node:crypto';

export type FileStatus = 'pass' | 'fail' | 'skipped' | 'absent' | 'unobserved';
export type ProbeVerdict = 'running' | 'red' | 'green' | 'infra' | 'unobserved';

export interface ProbeResult {
  readonly schemaVersion: 1;
  readonly tier: 'unit' | 'int';
  readonly sha: string;
  readonly outcome: 'pass' | 'fail' | 'nothing-ran' | 'inconclusive' | 'infra';
  readonly processStatus: number;
  readonly files: readonly { readonly path: string; readonly status: FileStatus }[];
}

const STATUSES: readonly string[] = ['pass', 'fail', 'skipped', 'absent', 'unobserved'];

/** `result.json` as the workflow wrote it, or undefined when it is not that shape. Extra fields are ignored. */
export function parseProbeResult(text: string): ProbeResult | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null) return undefined;
  const record = value as Record<string, unknown>;
  if (
    record.schemaVersion !== 1 ||
    (record.tier !== 'unit' && record.tier !== 'int') ||
    typeof record.sha !== 'string' ||
    record.sha.length === 0 ||
    typeof record.processStatus !== 'number' ||
    !Number.isInteger(record.processStatus) ||
    typeof record.outcome !== 'string' ||
    !['pass', 'fail', 'nothing-ran', 'inconclusive', 'infra'].includes(record.outcome)
  )
    return undefined;
  if (!Array.isArray(record.files)) return undefined;
  const files: { path: string; status: FileStatus }[] = [];
  for (const entry of record.files as unknown[]) {
    if (typeof entry !== 'object' || entry === null) return undefined;
    const file = entry as Record<string, unknown>;
    if (typeof file.path !== 'string' || typeof file.status !== 'string' || !STATUSES.includes(file.status))
      return undefined;
    files.push({ path: file.path, status: file.status as FileStatus });
  }
  return {
    schemaVersion: 1,
    tier: record.tier,
    sha: record.sha,
    outcome: record.outcome as ProbeResult['outcome'],
    processStatus: record.processStatus,
    files,
  };
}

/** `asked` is the files the cutter named; `sha` the commit it asked about (a result that names another is no evidence). */
export function readProbe(
  run: { readonly status: string; readonly conclusion: string | null },
  result: ProbeResult | undefined,
  asked: readonly string[],
  sha: string,
): ProbeVerdict {
  if (run.status !== 'completed') return 'running';
  // A run that was cancelled, timed out or never started says nothing, whatever it left behind.
  if (run.conclusion !== 'success' && run.conclusion !== 'failure') return 'infra';
  if (result === undefined) return 'infra';
  if (sha === '' || result.sha !== sha) return 'infra';
  // A watchdog can leave a partial failing JUnit report. The producer explicitly calls that infrastructure.
  if (result.outcome === 'infra' || (result.processStatus !== 0 && result.processStatus !== 1)) return 'infra';
  const named = result.files.filter(file => asked.includes(file.path));
  if (result.outcome === 'fail' && named.some(file => file.status === 'fail')) return 'red';
  // Every file the cutter asked about must be accounted for; one the result never mentions is unobserved.
  if (asked.some(path => !named.some(file => file.path === path))) return 'unobserved';
  // The process failed (a leak sweep, a crash, a hook) while every named file passed: not the failure we are chasing.
  if (result.processStatus !== 0) return 'infra';
  if (named.some(file => file.status === 'skipped' || file.status === 'unobserved')) return 'unobserved';
  return 'green';
}

/** The label a dispatch carries; the run echoes it in its name, so it can be found again by it and by nothing else. */
export const probeLabel = (
  train: number,
  head: string,
  sha: string,
  files: readonly string[],
  k: number,
  tier: string,
  attempt: number,
): string => {
  const identity = createHash('sha256')
    .update(JSON.stringify([head, sha, [...files].sort()]))
    .digest('hex')
    .slice(0, 24);
  return `train-${train}-${identity}-p${k}-${tier}-a${attempt}`;
};

/** The run name `train-bisect.yaml` gives a dispatch (`Train bisect <tier> <label> @ <ref>`) carries the label between spaces. */
export const runNameHasLabel = (name: string, label: string): boolean => name.includes(` ${label} @ `);

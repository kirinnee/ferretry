#!/usr/bin/env bun
/**
 * WHAT EACH INTEGRATION GROUP COSTS IN MEMORY, from the log integration.sh samples every 15 s (`memory-<part>.log`, in the
 * `integration-parts` artifact). One stream is a bun runner plus its Chromes; an 8x16 holds six of them in ~14 GB of its 16. This prints,
 * per group, its peak tree size (RSS summed, so the pages its Chromes share count twice) and its runner's; per part
 * (config/test-groups.json `job`) the largest SUM of its groups' trees in one sample; and the largest `memory.current` of the job's cgroup,
 * which is what a kill is decided by. It exits 1 when the cgroup's peak (or, in a log without that column, a part's RSS sum) is over
 * `--limit-mb` (default 13,000). It is how "group memory sized so nothing OOMs" is checked, not guessed.
 *
 *   bun scripts/ci/int-memory.ts [--limit-mb 13000] <memory-log>...
 */
import { readFileSync } from 'node:fs';

export interface Sample {
  readonly time: string;
  /** The job cgroup's memory.current in MB at this sample (what a kill is decided by); undefined when the log has none. */
  readonly cgroupMb: number | undefined;
  readonly trees: ReadonlyMap<string, number>;
  readonly runners: ReadonlyMap<string, number>;
}

/** One log line -> its per-group tree and runner megabytes; undefined for a line with no `groups=` field. */
export const parseSample = (line: string): Sample | undefined => {
  const groups = /\tgroups=([^\t]*)/.exec(line)?.[1];
  if (groups === undefined || groups === '') return undefined;
  const trees = new Map<string, number>();
  const runners = new Map<string, number>();
  for (const entry of groups.split(',')) {
    const match = /^([A-Za-z0-9_-]+):(\d+)\/(\d+)$/.exec(entry);
    if (match === null) continue;
    trees.set(match[1]!, Number(match[2]));
    runners.set(match[1]!, Number(match[3]));
  }
  const cgroup = /\tcgroup_mb=(\d+)/.exec(line)?.[1];
  return {
    time: line.split('\t')[0] ?? '',
    cgroupMb: cgroup === undefined ? undefined : Number(cgroup),
    trees,
    runners,
  };
};

export interface Report {
  readonly groups: ReadonlyMap<string, { tree: number; runner: number }>;
  readonly parts: ReadonlyMap<string, { sum: number; at: string }>;
  /** The largest memory.current any sample saw, and when. */
  readonly cgroup: { mb: number; at: string } | undefined;
}

/** Peak per group, and per part the largest sum of its groups' trees in one sample. */
export const report = (samples: readonly Sample[], jobOf: ReadonlyMap<string, string>): Report => {
  const groups = new Map<string, { tree: number; runner: number }>();
  const parts = new Map<string, { sum: number; at: string }>();
  let cgroup: { mb: number; at: string } | undefined;
  for (const sample of samples) {
    if (sample.cgroupMb !== undefined && sample.cgroupMb > (cgroup?.mb ?? -1))
      cgroup = { mb: sample.cgroupMb, at: sample.time };
    const sums = new Map<string, number>();
    for (const [group, tree] of sample.trees) {
      const peak = groups.get(group) ?? { tree: 0, runner: 0 };
      groups.set(group, {
        tree: Math.max(peak.tree, tree),
        runner: Math.max(peak.runner, sample.runners.get(group) ?? 0),
      });
      const job = jobOf.get(group);
      if (job !== undefined) sums.set(job, (sums.get(job) ?? 0) + tree);
    }
    for (const [job, sum] of sums) if (sum > (parts.get(job)?.sum ?? -1)) parts.set(job, { sum, at: sample.time });
  }
  return { groups, parts, cgroup };
};

const main = (): number => {
  const args = process.argv.slice(2);
  let limit = 13000;
  const logs: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--limit-mb') limit = Number(args[++i]);
    else logs.push(args[i]!);
  }
  if (logs.length === 0 || !Number.isFinite(limit)) {
    console.error('usage: int-memory.ts [--limit-mb 13000] <memory-log>...');
    return 2;
  }
  const config = JSON.parse(readFileSync('config/test-groups.json', 'utf8')) as {
    int: { name: string; job: string }[];
  };
  const jobOf = new Map(config.int.map(group => [group.name, group.job]));
  const samples = logs.flatMap(log =>
    readFileSync(log, 'utf8')
      .split('\n')
      .map(parseSample)
      .filter((sample): sample is Sample => sample !== undefined),
  );
  const { groups, parts, cgroup } = report(samples, jobOf);
  for (const [group, peak] of [...groups].sort((a, b) => b[1].tree - a[1].tree))
    console.log(
      `${String(peak.tree).padStart(6)} MB tree  ${String(peak.runner).padStart(6)} MB runner  job ${jobOf.get(group) ?? '?'}  ${group}`,
    );
  let status = 0;
  for (const [job, { sum, at }] of [...parts].sort()) {
    // Without the cgroup column the RSS sum is all there is, so it decides; with it, the sum (which counts the pages a group's Chromes share
    // twice) is only shown and the cgroup's own peak decides.
    const over = sum > limit;
    if (over && cgroup === undefined) status = 1;
    console.log(
      `part ${job}: peak ${sum} MB of its groups' RSS at once (${at})${over ? `  over ${limit}${cgroup === undefined ? '' : ' (RSS counts shared pages twice)'}` : ''}`,
    );
  }
  if (cgroup !== undefined) {
    const over = cgroup.mb > limit;
    if (over) status = 1;
    console.log(`cgroup: peak ${cgroup.mb} MB held by the job (${cgroup.at})${over ? `  OVER ${limit}` : ''}`);
  }
  return status;
};

if (import.meta.main) process.exit(main());

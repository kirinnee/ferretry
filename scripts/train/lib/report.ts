/**
 * `train.ts report --days N`: what trains cost and how long a PR waits, computed from GitHub's own records (the
 * adapter reads them), never from the cache. Pure: records in, numbers out.
 */

export interface RunRecord {
  readonly id: number;
  /** `full` = the train's CI run; `targeted` = a train-bisect run. */
  readonly kind: 'full' | 'targeted';
  readonly attempt: number;
  readonly conclusion: 'success' | 'failure' | 'cancelled' | 'other';
  readonly vcpuMinutes: number;
}

export interface TrainRecordForReport {
  readonly n: number;
  readonly landed: boolean;
  /** The members of the first manifest, and of the last. */
  readonly firstMembers: readonly number[];
  readonly lastMembers: readonly number[];
  readonly runs: readonly RunRecord[];
  /** The base was shown red (a targeted run on the bare base failed). */
  readonly baseRed: boolean;
}

export interface MemberTimes {
  readonly pr: number;
  readonly readyAt: string;
  readonly mergedAt?: string;
}

export interface ReportInput {
  readonly trains: readonly TrainRecordForReport[];
  readonly members: readonly MemberTimes[];
}

export interface Report {
  readonly trains: number;
  readonly landedTrains: number;
  readonly landedPrs: number;
  readonly fullRuns: number;
  readonly targetedRuns: number;
  readonly reruns: number;
  readonly rerunsRecovered: number;
  readonly ejections: number;
  readonly baseReds: number;
  readonly vcpuMinutes: number;
  readonly vcpuMinutesPerLandedPr: number | undefined;
  readonly readyToMergedMinutes: { readonly p50: number; readonly p95: number } | undefined;
}

/** Nearest-rank percentile of an ascending list. */
export function percentile(sorted: readonly number[], p: number): number {
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[Math.min(sorted.length, rank) - 1] as number;
}

export function buildReport(input: ReportInput): Report {
  const runs = input.trains.flatMap(train => train.runs);
  const landedPrs = input.trains.filter(t => t.landed).reduce((sum, t) => sum + t.lastMembers.length, 0);
  const vcpu = runs.reduce((sum, run) => sum + run.vcpuMinutes, 0);
  const ejections = input.trains.reduce(
    (sum, t) => sum + t.firstMembers.filter(pr => !t.lastMembers.includes(pr)).length,
    0,
  );
  const waits = input.members
    .filter(m => m.mergedAt !== undefined)
    .map(m => (new Date(m.mergedAt as string).getTime() - new Date(m.readyAt).getTime()) / 60_000)
    .sort((a, b) => a - b);
  const reruns = runs.filter(run => run.attempt > 1);
  return {
    trains: input.trains.length,
    landedTrains: input.trains.filter(t => t.landed).length,
    landedPrs,
    fullRuns: runs.filter(run => run.kind === 'full').length,
    targetedRuns: runs.filter(run => run.kind === 'targeted').length,
    reruns: reruns.length,
    rerunsRecovered: reruns.filter(run => run.conclusion === 'success').length,
    ejections,
    baseReds: input.trains.filter(t => t.baseRed).length,
    vcpuMinutes: Math.round(vcpu),
    vcpuMinutesPerLandedPr: landedPrs === 0 ? undefined : Math.round(vcpu / landedPrs),
    readyToMergedMinutes:
      waits.length === 0
        ? undefined
        : { p50: Math.round(percentile(waits, 50)), p95: Math.round(percentile(waits, 95)) },
  };
}

export function reportText(report: Report, days: number): string {
  const per = report.vcpuMinutesPerLandedPr === undefined ? 'n/a' : `${report.vcpuMinutesPerLandedPr}`;
  const wait =
    report.readyToMergedMinutes === undefined
      ? 'n/a'
      : `p50 ${report.readyToMergedMinutes.p50} min, p95 ${report.readyToMergedMinutes.p95} min`;
  return [
    `Merge train, last ${days} days (from GitHub):`,
    `  trains: ${report.trains} (${report.landedTrains} landed, ${report.landedPrs} PRs landed)`,
    `  runs: ${report.fullRuns} full, ${report.targetedRuns} targeted; ${report.reruns} reruns (${report.rerunsRecovered} recovered)`,
    `  ejections: ${report.ejections}; base reds: ${report.baseReds}`,
    `  cost: ${report.vcpuMinutes} vCPU-min, ${per} vCPU-min per landed PR`,
    `  READY to merged: ${wait}`,
  ].join('\n');
}

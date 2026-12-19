/**
 * Reading a red train: was it infrastructure, and if not, which member did it?
 *
 * 1. **Infra** (`classify`): a job cancelled, timed out or lost its runner with no failing test in its report. A test
 *    that is red has already had its one rerun inside the tier (config/test-quarantine.json), so it is real and goes to
 *    attribution; the cutter adds no second retry layer.
 * 2. **Attribute by scope** (`attribute`): each failing test file maps to its package, each member to the packages its
 *    change reaches (the closure Ready CI used). Exactly one member reaches a failing file's package: that member is a
 *    suspect. Every failing file with exactly one owner → the owners are named. Any doubt (two members reach it, or
 *    none, or a platform package that every member could reach) → the caller bisects.
 */
import type { Tier } from './types.ts';

export type JobConclusion = 'failure' | 'cancelled' | 'timed_out' | 'startup_failure' | 'action_required' | 'stale';

export interface FailedJob {
  readonly name: string;
  readonly conclusion: JobConclusion;
  readonly kind: 'unit' | 'int' | 'gate' | 'other';
  /** Failing test files (unit, int) or the files a gate names (gate); empty when the report names none. */
  readonly files: readonly string[];
  readonly runnerLost: boolean;
  /** A judge failed only to repeat an upstream job's verdict. It supplies no independent failure evidence. */
  readonly secondary?: boolean;
}

export interface FailureReport {
  readonly runId: number;
  readonly attempt?: number;
  readonly url: string;
  readonly jobs: readonly FailedJob[];
  /** vCPU-minutes the run spent (for "the CI minutes thrown away"). */
  readonly vcpuMinutes?: number;
}

export type Classification =
  | { readonly kind: 'infra'; readonly jobs: readonly string[] }
  | {
      readonly kind: 'files';
      readonly tests: Readonly<Record<Tier, readonly string[]>>;
      readonly gates: readonly string[];
    }
  | { readonly kind: 'unknown'; readonly jobs: readonly string[] };

const isInfra = (job: FailedJob): boolean =>
  job.files.length === 0 && (job.runnerLost || ['cancelled', 'timed_out', 'startup_failure'].includes(job.conclusion));

/** `/tests/integration/` → int; a `tests/unit` file or any other package test → unit; anything else has no tier. */
export function tierOfFile(file: string): Tier | undefined {
  if (!file.startsWith('packages/')) return undefined;
  if (/\/tests\/(integration|sit|realworld|perf)\//u.test(file))
    return /\/tests\/integration\//u.test(file) ? 'int' : undefined;
  return /\.test\.[cm]?[jt]sx?$/u.test(file) ? 'unit' : undefined;
}

export function classify(report: FailureReport): Classification {
  const tests: Record<Tier, string[]> = { unit: [], int: [] };
  const gates: string[] = [];
  for (const job of report.jobs) {
    if (job.kind === 'gate') gates.push(...job.files);
    else
      for (const file of job.files) {
        const tier = job.kind === 'int' ? 'int' : job.kind === 'unit' ? 'unit' : tierOfFile(file);
        if (tier !== undefined) tests[tier].push(file);
      }
  }
  const unique = (list: string[]): string[] => [...new Set(list)].sort();
  const found = { unit: unique(tests.unit), int: unique(tests.int) };
  if (found.unit.length + found.int.length + gates.length > 0)
    return { kind: 'files', tests: found, gates: unique(gates) };
  const failed = report.jobs.filter(job => !job.secondary);
  if (failed.length > 0 && failed.every(isInfra)) return { kind: 'infra', jobs: failed.map(job => job.name) };
  return { kind: 'unknown', jobs: failed.map(job => job.name) };
}

export interface MemberReach {
  readonly pr: number;
  /** The scope run is FULL for this member (a doubt, a label, a root file): it reaches everything. */
  readonly full: boolean;
  /** The plugin packages its change reaches (folder, repo-relative). */
  readonly plugins: ReadonlySet<string>;
  /** Every file it changes. */
  readonly changed: readonly string[];
}

const PLUGIN_ROOT = 'packages/plugins/';
const isPlugin = (rel: string): boolean => rel.startsWith(PLUGIN_ROOT) && !rel.slice(PLUGIN_ROOT.length).includes('/');

/** The package folder a repo-relative file belongs to: the longest folder in `packages`. */
export function packageOf(file: string, packages: readonly string[]): string | undefined {
  let best: string | undefined;
  for (const rel of packages)
    if (file.startsWith(`${rel}/`) && (best === undefined || rel.length > best.length)) best = rel;
  return best;
}

/** Does this member's change reach a package? A platform package's tests always run, so any member may reach it. */
export function reaches(member: MemberReach, pkg: string | undefined): boolean {
  if (member.full || pkg === undefined) return true;
  if (!isPlugin(pkg)) return true;
  return member.plugins.has(pkg) || member.changed.some(file => file.startsWith(`${pkg}/`));
}

export interface Attribution {
  /** Members that are the only owner of at least one failing file, with those files. */
  readonly suspects: readonly { readonly pr: number; readonly files: readonly string[] }[];
  /** Failing test files with zero or several possible owners. */
  readonly unresolvedTests: readonly string[];
  /** Gate files no single member changed. */
  readonly unresolvedGates: readonly string[];
}

export function attribute(
  tests: readonly string[],
  gates: readonly string[],
  members: readonly MemberReach[],
  packages: readonly string[],
): Attribution {
  const owned = new Map<number, string[]>();
  const unresolvedTests: string[] = [];
  const unresolvedGates: string[] = [];
  const own = (pr: number, file: string): void => void owned.set(pr, [...(owned.get(pr) ?? []), file]);

  for (const file of tests) {
    const pkg = packageOf(file, packages);
    const owners = members.filter(member => reaches(member, pkg));
    if (owners.length === 1) own((owners[0] as MemberReach).pr, file);
    else unresolvedTests.push(file);
  }
  for (const file of gates) {
    const owners = members.filter(member => member.changed.includes(file));
    if (owners.length === 1) own((owners[0] as MemberReach).pr, file);
    else unresolvedGates.push(file);
  }
  const order = members.map(member => member.pr);
  const suspects = [...owned.entries()]
    .sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]))
    .map(([pr, files]) => ({ pr, files }));
  return { suspects, unresolvedTests, unresolvedGates };
}

/** The member files two members both changed with a file in conflict: who a conflict is "with". */
export function conflictingWith(
  conflictFiles: readonly string[],
  earlier: readonly { readonly pr: number; readonly changed: readonly string[] }[],
): number[] {
  return earlier.filter(member => member.changed.some(file => conflictFiles.includes(file))).map(member => member.pr);
}

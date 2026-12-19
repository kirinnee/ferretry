/**
 * The seams. `lib/` is pure and `service.ts` decides; every read of and write to the world goes through one of these
 * ports, handed to the cutter's constructor. Real implementations are `adapters/*`; tests use an in-memory world.
 */
import type { FailureReport, MemberReach } from './lib/attribution.ts';
import type { ProbeVerdict } from './lib/probe.ts';
import type { ReportInput } from './lib/report.ts';
import type { CutterState, Member, PrStateInfo, Snapshot, Tier } from './lib/types.ts';

export interface BuildPlan {
  readonly n: number;
  readonly baseSha: string;
  readonly members: readonly Member[];
  /** Clash-fix commits (`Train-Fix-For:`), cherry-picked in order after the merges. */
  readonly fixes: readonly string[];
}

export interface BuildResult {
  readonly merged: readonly { readonly pr: number; readonly mergeSha: string }[];
  /** Members that did not merge cleanly: left out, with the files in conflict. */
  readonly conflicts: readonly { readonly pr: number; readonly files: readonly string[] }[];
  /** Fix commits that did not apply. */
  readonly fixConflicts: readonly string[];
}

export type ReachOf = Omit<MemberReach, 'pr'>;

export interface GitPort {
  fetch(): Promise<void>;
  /** The tip of `origin/<base>`. */
  baseSha(): Promise<string>;
  /** Builds `train/<n>` locally in the build worktree from the base: one `--no-ff` merge per member. Writes no remote. */
  build(plan: BuildPlan): Promise<BuildResult>;
  /** The empty manifest commit on the built branch; returns the new head sha. */
  commitManifest(message: string): Promise<string>;
  /** Pushes the built branch: force-with-lease against `leaseSha` (undefined: the branch must not exist). */
  publish(branch: string, leaseSha: string | undefined): Promise<void>;
  /** Builds and pushes `train-probe/<n>-<k>`: the base plus the first k members. */
  buildProbe(plan: BuildPlan & { readonly k: number }): Promise<{ readonly ref: string; readonly sha: string }>;
  deleteBranches(refs: readonly string[]): Promise<void>;
  /** What a member's change reaches, by the same scope closure Ready CI used. */
  reachOf(baseSha: string, headSha: string): Promise<ReachOf>;
  /** Every workspace package folder, repo-relative. */
  packages(): Promise<readonly string[]>;
  /** `Train-Fix-For: #a #b` on a commit: the PR numbers, or undefined when there is no such trailer. */
  fixTrailer(sha: string): Promise<readonly number[] | undefined>;
  /** Fast-forwards the cutter's own worktree to the base (only after a green train lands). */
  fastForwardCutter(): Promise<'moved' | 'unchanged' | 'refused'>;
}

export interface OpenTrainPr {
  readonly branch: string;
  readonly headSha: string;
  readonly base: string;
  readonly title: string;
  readonly body: string;
}

export interface GhPort {
  /** ONE paged GraphQL query: viewer, open PRs and open train PRs with their statuses. Never silently truncates. */
  snapshot(): Promise<Snapshot>;
  prStates(numbers: readonly number[]): Promise<readonly PrStateInfo[]>;
  /** The highest `train/<n>` number ever opened (open or closed). */
  highestTrainNumber(): Promise<number>;
  /** The failed run behind the current Train CI verdict, after a newer completed attempt when an infra rerun is pending. */
  failureReport(
    headSha: string,
    verdict: import('./lib/types.ts').CiStatus,
    after?: { readonly id: number; readonly attempt: number },
  ): Promise<FailureReport | undefined>;
  /** vCPU-minutes the head's runs spent so far. */
  vcpuMinutes(headSha: string): Promise<number | undefined>;
  rerunFailedJobs(runId: number): Promise<void>;
  /**
   * Dispatches the targeted workflow (inputs: ref, files, tier, label) and returns THE run it started: the id the
   * dispatch answers with, or the run whose name echoes the unique `label`; never "the newest run".
   */
  dispatchBisect(input: {
    readonly ref: string;
    readonly files: readonly string[];
    readonly tier: Tier;
    readonly label: string;
  }): Promise<number>;
  /** What one dispatched run says about `files` on commit `sha`, read from its `result.json` (see `lib/probe.ts`). */
  bisectResult(runId: number, files: readonly string[], sha: string): Promise<ProbeVerdict>;
  /** Confirm an uncertain create before retrying it; refuse a closed, moved or retargeted PR. */
  findTrainPr(input: OpenTrainPr): Promise<{ readonly number: number; readonly url: string } | undefined>;
  openTrainPr(input: OpenTrainPr): Promise<{ readonly number: number; readonly url: string }>;
  editPr(
    number: number,
    edit: { readonly base?: string; readonly body?: string; readonly title?: string },
  ): Promise<void>;
  closePr(number: number): Promise<void>;
  comment(number: number, body: string): Promise<void>;
  addLabels(number: number, labels: readonly string[]): Promise<void>;
  removeLabels(number: number, labels: readonly string[]): Promise<void>;
  /** A merge commit, refused when the head moved (`--match-head-commit`). */
  mergePr(
    number: number,
    input: {
      readonly matchHead: string;
      readonly matchBase: string;
      readonly manifest: import('./lib/manifest.ts').Manifest;
      readonly subject: string;
    },
  ): Promise<void>;
  reportData(days: number): Promise<ReportInput>;
}

export type NotifyKind = 'blocker' | 'action' | 'fyi';

export interface FyPort {
  /** `fy send <lead>`; false when the lead cannot be reached. */
  send(lead: string, kind: NotifyKind, message: string): Promise<boolean>;
  /** The owner's agenda: only for what the owner must do. */
  agenda(input: { readonly title: string; readonly ask: string }): Promise<void>;
  boardStatus(task: string, line: string): Promise<void>;
  boardLink(task: string, prUrl: string): Promise<void>;
}

export interface NamespacePort {
  /** Minutes the oldest queued paid-runner job has waited (0 when none is queued). */
  oldestQueuedMinutes(): Promise<number>;
}

export interface StatePort {
  load(): Promise<CutterState>;
  save(state: CutterState): Promise<void>;
  /** The hold file: present, and how many hours old. */
  hold(): Promise<{ readonly present: boolean; readonly ageHours: number }>;
}

export interface ClockPort {
  now(): Date;
}

export interface Ports {
  readonly git: GitPort;
  readonly gh: GhPort;
  readonly fy: FyPort;
  readonly namespace: NamespacePort;
  readonly state: StatePort;
  readonly clock: ClockPort;
  /** One line of the tick's log (printed; in a dry run it is the plan). */
  readonly log: (line: string) => void;
}

/** The cutter's vocabulary: what it reads from GitHub, what it remembers, what it decides. Plain data, no behaviour. */

/** The labels the cutter reads and writes. `ready` and the rest are created by the Ready CI pull request. */
export const LABEL = {
  ready: 'ready',
  reviewing: 'reviewing',
  train: 'train',
  ejected: 'train-ejected',
  now: 'train-now',
  hotfix: 'hotfix',
  fullCi: 'full-ci',
} as const;

/** The commit-status contexts the cutter reads. */
export const CONTEXT = { ready: 'Ready CI', full: 'Full CI', train: 'Train CI' } as const;

export const MANIFEST_SUBJECT = 'chore(train): manifest';

export type CiState = 'success' | 'failure' | 'pending' | 'none';

export interface CiStatus {
  readonly state: CiState;
  /** When GitHub last set this state (ISO), if there is one. */
  readonly at?: string;
  readonly url?: string;
}

export const NO_STATUS: CiStatus = { state: 'none' };

export interface PrInfo {
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly headRef: string;
  readonly headSha: string;
  readonly baseRef: string;
  readonly labels: readonly string[];
  readonly draft: boolean;
  readonly createdAt: string;
  /** When the `ready` label was last added (ISO). */
  readonly readyAt?: string;
  readonly readyCi: CiStatus;
  readonly url: string;
}

export interface TrainPrInfo extends PrInfo {
  readonly headRepository: string;
  readonly fullCi: CiStatus;
  readonly trainCi: CiStatus;
  /** The message of the head commit: the manifest, when the cutter's own commit is last. */
  readonly headMessage: string;
  /** When the head commit was pushed (ISO). */
  readonly headAt: string;
}

/** Everything one tick reads from GitHub in one paged query. */
export interface Snapshot {
  /** `viewer.login`: the account the host's `gh` acts as. */
  readonly viewer: string;
  /** Open pull requests that are not train PRs. */
  readonly prs: readonly PrInfo[];
  /** Open pull requests whose head is `train/*`. */
  readonly trains: readonly TrainPrInfo[];
}

export type PrState = 'OPEN' | 'MERGED' | 'CLOSED';

export interface PrStateInfo {
  readonly number: number;
  readonly state: PrState;
  readonly mergedAt?: string;
  readonly closedAt?: string;
  readonly mergeCommit?: string;
}

export interface Member {
  readonly pr: number;
  readonly sha: string;
}

export type TrainKind = 'day' | 'night' | 'follow-on' | 'now' | 'express' | 'manual';

/** The phase of one open train; the legal moves between them are `machine.ts`. */
export type Phase =
  | 'testing'
  | 'green'
  | 'red'
  | 'rerun-flake'
  | 'base-red'
  | 'inconclusive'
  | 'attributing'
  | 'bisecting'
  | 'fixing'
  | 'ejecting'
  | 'recut'
  | 'aborted'
  | 'landed';

export interface Probe {
  /** The prefix length: base + the first k members. */
  readonly k: number;
  /** The branch the probe was built on, and its commit. */
  readonly ref: string;
  readonly sha: string;
  /** One dispatched run per tier, by tier; empty until dispatched. */
  readonly runs: readonly { readonly tier: Tier; readonly runId: number }[];
  /** How many times this probe was dispatched (a probe that proved nothing is run again, a bounded number of times). */
  readonly attempts?: number;
  /** `red`, `green` once every run finished; undefined while running. */
  readonly result?: 'red' | 'green';
}

export type Tier = 'unit' | 'int';

export interface BisectState {
  /** The members being searched, in train order. */
  readonly members: readonly number[];
  /** The failing files, by tier. */
  readonly files: Readonly<Record<Tier, readonly string[]>>;
  readonly lo: number;
  readonly hi: number;
  /** True once the base (k = 0) has been shown green. */
  readonly baseChecked: boolean;
  readonly probes: readonly Probe[];
}

export interface FixState {
  readonly pr: number;
  readonly round: number;
  /** ISO deadline for the author's fix. */
  readonly deadline: string;
  readonly files: readonly string[];
}

export interface TrainRecord {
  readonly n: number;
  readonly kind: TrainKind;
  readonly prNumber: number;
  readonly prUrl: string;
  readonly baseSha: string;
  readonly headSha: string;
  readonly cutAt: string;
  /** When the current head was pushed. */
  readonly pushedAt: string;
  readonly members: readonly Member[];
  readonly phase: Phase;
  readonly infraReruns: number;
  readonly fixes: readonly string[];
  readonly ejected: readonly { readonly pr: number; readonly reason: string }[];
  readonly greenAt?: string;
  /** When the current red was first seen (ISO). */
  readonly redAt?: string;
  /** The failing files the current red was read from, and the run they were read in. */
  readonly failing?: readonly string[];
  readonly runUrl?: string;
  readonly bisect?: BisectState;
  readonly fix?: FixState;
  /** Each member's fix rounds used (fix-hold). */
  readonly rounds: Readonly<Record<string, number>>;
  readonly lastRunReadAt?: string;
  /** An infra rerun is not evidence until this run has completed a newer attempt. */
  readonly awaitingRun?: { readonly id: number; readonly attempt: number };
}

export interface LandedRecord {
  readonly n: number;
  readonly prNumber: number;
  readonly kind: TrainKind;
  readonly members: readonly Member[];
  readonly mergedAt: string;
  readonly cutAt: string;
  readonly greenAt: string;
}

export interface HistoryEntry {
  readonly n: number;
  readonly outcome: 'landed' | 'aborted';
  readonly cutAt: string;
  readonly endedAt: string;
  /** cut → green, in minutes (landed trains only). */
  readonly wallMinutes?: number;
}

/** The cutter's cache. GitHub is the truth; a lost file loses nothing that cannot be read again. */
export interface CutterState {
  readonly lastN: number;
  readonly current?: TrainRecord;
  /** Published branch whose PR creation has not yet been confirmed. Reuse its exact head when retrying. */
  readonly opening?: {
    readonly train: TrainRecord;
    readonly body: string;
    readonly nightKey?: string;
  };
  /** A train whose merge was seen and whose members are being checked. */
  readonly landing?: LandedRecord;
  readonly history: readonly HistoryEntry[];
  /** pr → ISO time of the retarget; Ready CI must be newer than this. */
  readonly retargeted: Readonly<Record<string, string>>;
  /** pr → the head it was ejected at; it rejoins only with a new head. */
  readonly ejectedAt: Readonly<Record<string, string>>;
  readonly followOn: boolean;
  readonly reviewHoldSince?: string;
  readonly lastNightKey?: string;
  readonly namespaceBusySince?: string;
  /** alarm key → ISO time it was last sent. */
  readonly alarms: Readonly<Record<string, string>>;
  readonly commented: readonly string[];
  readonly lastPhaseLine?: string;
  readonly failedTicks: number;
  readonly loginAgendaAt?: string;
}

export const EMPTY_STATE: CutterState = {
  lastN: 0,
  history: [],
  retargeted: {},
  ejectedAt: {},
  followOn: false,
  alarms: {},
  commented: [],
  failedTicks: 0,
};

export type WaitReason = 'idle' | 'below-threshold' | 'review-hold' | 'namespace-busy' | 'hold-file' | 'dependency';

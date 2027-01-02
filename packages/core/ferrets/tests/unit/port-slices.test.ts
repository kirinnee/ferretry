/**
 * `FerretsApi` is composed (generated) from `contract/ports/*.port.ts`. This pins that the composition is the SAME
 * interface the single hand-written one was: `FerretsApiAtBase` is that interface copied from the commit before the
 * split (signatures only, doc comments left out), and a member added, dropped, renamed, made optional or retyped by the
 * split makes the `Equal` below fail the typecheck.
 */
import { expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/kernel/contract';
import type { Instant, Result } from '@ferretry/std';
import type { FerretCausesRead } from '../../contract/causes.ts';
import type { HarnessHistorySource } from '../../contract/history.ts';
import type { FerretState, FerretSummary, HarnessKey, PackId } from '../../contract/ids.ts';
import type { ConversationImport, HarnessFacts, RunnerHandle, TurnUsage } from '../../contract/kinds.ts';
import type { LaunchOrigin } from '../../contract/launch-origin.ts';
import type { RestartQueueEntry } from '../../contract/session-restart.ts';
import type { LaunchRecord } from '../../contract/state/launch-record.state.ts';
import type { RelocatedFile, RelocationSource } from '../../contract/ports/reads.port.ts';
import type {
  RepoWorktreeListResponse,
  RemovedWorktree,
  WorktreeRemovalDecision,
  GuardedWorktreeRemovalRequest,
  ProjectWorktreeRemovalRequest,
} from '../../contract/worktrees.ts';
import type {
  AutoResumeReport,
  FerretAddress,
  FerretFolderListing,
  FerretHarness,
  FerretIngestEvidence,
  FerretLoginTimeline,
  FerretPaneLimit,
  FerretPrompt,
  FerretRuntimeRecord,
  FerretRuntimeRename,
  FerretsApi,
  FerretTurns,
  FerretWorkBranch,
  ManagedWorktreeSummary,
  MoveFailure,
  MoveOptions,
  ResumeOptions,
  ForksApi,
  TailApi,
  RuntimeControlApi,
  Sitrep,
  StartCall,
  StartFailure,
  StartRequest,
  StartReservation,
  StopOnly,
} from '../../contract/port.ts';
import type { AgentJob, StoppedAgentJobs } from '../../contract/move.ts';
import type { AgentControl, LimitsFile } from '../../contract/state.ts';
import type { CompactAt } from '../../contract/view/compact-at.ts';

interface FerretsApiAtBase {
  launchFacts(ferret: FerretId): Promise<{ readonly model: string; readonly effort?: string } | undefined>;
  effectiveLimits?(): Promise<LimitsFile>;
  get(ferret: FerretId): Promise<FerretSummary | undefined>;
  resolve(reference: string): Promise<FerretAddress>;
  list(filter?: {
    readonly state?: FerretState;
    readonly parent?: FerretId;
    readonly pack?: PackId;
    readonly live?: true;
  }): Promise<readonly FerretSummary[]>;
  rosterComplete?(): Promise<boolean>;
  launchDrift?(ferret: FerretId): Promise<'current' | 'mode' | 'other' | 'unknown'>;
  mayTouch(caller: FerretId, target: FerretId): boolean;
  children(ferret: FerretId): readonly FerretId[];
  harnesses(): readonly HarnessKey[];
  harnessFacts(key: HarnessKey): HarnessFacts | undefined;
  harnessRuntime?: FerretsApi['harnessRuntime'];
  harnessInstall?: FerretsApi['harnessInstall'];
  rereadHarnessInstall?: FerretsApi['rereadHarnessInstall'];
  importConversation?(
    harness: HarnessKey,
    input: ConversationImport,
  ): Promise<Result<void, { readonly reason: string }>>;
  historySources?(): Promise<
    readonly { readonly harness: HarnessKey; readonly sources: readonly HarnessHistorySource[] }[]
  >;
  start(request: StartRequest, origin: LaunchOrigin, call?: StartCall): Promise<Result<FerretId, StartFailure>>;
  reserve(
    requestId: string,
    digest: string,
  ): Promise<Result<FerretId, { readonly code: 'digest-mismatch' } | StartFailure>>;
  reservationOf(requestId: string): Promise<StartReservation | undefined>;
  reservationsWith(prefix: string): Promise<readonly StartReservation[]>;
  stop(ferret: FerretId, how: 'polite' | 'now', reason?: string, only?: StopOnly): Promise<void>;
  resume(
    ferret: FerretId,
    message: string | undefined,
    options: ResumeOptions,
  ): Promise<Result<FerretId, StartFailure>>;
  attach(ferret: FerretId, handle: RunnerHandle, origin: LaunchOrigin): Promise<Result<FerretId, StartFailure>>;
  handle(ferret: FerretId): Promise<RunnerHandle | undefined>;
  workFolder(ferret: FerretId): Promise<{ readonly folder: string } | undefined>;
  listFolder?(ferret: FerretId, path: string | undefined, caller?: FerretId): Promise<FerretFolderListing | undefined>;
  sitrep(ferret: FerretId): Promise<Sitrep | undefined>;
  summary(ferret: FerretId): Promise<string | undefined>;
  managedWorktrees?(): Promise<readonly ManagedWorktreeSummary[]>;
  relocateWorktrees?(from: string, to: string): Promise<void>;
  workBranch?(ferret: FerretId): Promise<FerretWorkBranch | undefined>;
  causes?(ferret: FerretId): Promise<FerretCausesRead>;
  bootId?(): Promise<string | undefined>;
  repoWorktrees?(commonDir: string, only?: string): Promise<RepoWorktreeListResponse>;
  checkWorktreeRemoval?(path: string, currentWorkingDirectory?: string): Promise<WorktreeRemovalDecision>;
  removeWorktree?(request: GuardedWorktreeRemovalRequest): Promise<RemovedWorktree>;
  removeProjectWorktree?(request: ProjectWorktreeRemovalRequest): Promise<RemovedWorktree>;
  systemCallsign?(prefix: 'warden' | 'learning' | 'pack'): Promise<string>;
  agentControl(ferret: FerretId): Promise<AgentControl>;
  lastAutoResume?(): Promise<AutoResumeReport | null>;
  ownKillFolder?(): Promise<string | undefined>;
  displayModel?(ferret: FerretId): Promise<string | undefined>;
  ingestEvidence?(ferret: FerretId): Promise<FerretIngestEvidence | undefined>;
  loginTimeline?(ferret: FerretId): Promise<FerretLoginTimeline | undefined>;
  turnUsage(ferret: FerretId, since?: Instant): Promise<readonly TurnUsage[] | undefined>;
  harness?(ferret: FerretId, caller?: FerretId): Promise<FerretHarness | undefined>;
  turns?(ferret: FerretId, caller?: FerretId): Promise<FerretTurns | undefined>;
  prompt?(ferret: FerretId, caller?: FerretId): Promise<FerretPrompt | undefined>;
  lastSnapshot?(ferret: FerretId, caller?: FerretId): Promise<string | undefined>;
  move?(
    ferret: FerretId,
    runtime: string,
    options: MoveOptions,
    caller?: FerretId,
  ): Promise<Result<FerretSummary, MoveFailure>>;
  adoptTitle?(ferret: FerretId, title: string): Promise<'adopted' | 'kept'>;
  moveKeep?(ferret: FerretId): Promise<{ readonly model: string; readonly effort?: string } | undefined>;
  backgroundJobs?(ferret: FerretId): Promise<readonly AgentJob[]>;
  moveRefusal?(
    ferret: FerretId,
    runtime: string,
    keep: { readonly model: string; readonly effort?: string },
  ): Promise<string | undefined>;
  stopBackgroundJobs?(ferret: FerretId, stillMay: () => Promise<boolean>): Promise<StoppedAgentJobs>;
  compactAt?(ferret: FerretId, caller?: FerretId): Promise<CompactAt | undefined>;
  setCompactAt?(ferret: FerretId, value: CompactAt | undefined, caller?: FerretId): Promise<void>;
  paneLimits?(): Promise<readonly FerretPaneLimit[]>;
  runtimeRecords?(): Promise<readonly FerretRuntimeRecord[]>;
  repointRuntime?(rename: FerretRuntimeRename): Promise<number>;
  markStalled?(ferret: FerretId, stalled: boolean): Promise<boolean>;
  markLoginEnded?(loginId: string, signIn: number, reason: string): Promise<void>;
  markLoginRestored?(loginId: string, signIn: number): Promise<void>;
  exclusive?<T>(ferret: FerretId, work: () => Promise<T>): Promise<T>;
  runtimeControl?: RuntimeControlApi['runtimeControl'];
  relocationSource?(ferret: FerretId): Promise<RelocationSource | undefined>;
  relocationRestore?(ferret: FerretId, files: readonly RelocatedFile[]): Promise<void>;
  relocationProtect?(
    ferret: FerretId,
    to: { readonly daemonId: string; readonly ferretId: string; readonly machine: string },
  ): Promise<void>;
  forks?: ForksApi['forks'];
  launchRecord?(ferret: FerretId): Promise<LaunchRecord | undefined>;
  readonly tailFeed?: TailApi['tailFeed'];
  readonly tailView?: TailApi['tailView'];
  readonly tailSend?: TailApi['tailSend'];
  readonly tailPage?: TailApi['tailPage'];
  readonly tailAfter?: TailApi['tailAfter'];
  readonly tailAround?: TailApi['tailAround'];
  readonly tailSearch?: TailApi['tailSearch'];
  readonly tailRecord?: TailApi['tailRecord'];
  readonly registerTailDelivery?: TailApi['registerTailDelivery'];
  readonly tailProcess?: TailApi['tailProcess'];
  readonly tailHost?: TailApi['tailHost'];
  purgeDone?(ferret: FerretId): Promise<boolean | undefined>;
  archivedFerrets?(sinceMs?: number): readonly FerretId[] | undefined;
  foldersGone?(ferrets: readonly FerretId[]): Promise<readonly FerretId[] | undefined>;
  waitingRestarts?(): Promise<readonly RestartQueueEntry[]>;
}

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

/** Pins the pre-split interface, excluding the additive trash methods (`trashPaths` is exercised by the safe-trash tests) and the additive reads `boundConversation`, `readProjectFileAsPerson`, `workRule`, `mayHandOver`, `tellChangedRules` and `scriptBehind`. */
const composedIsTheBaseInterface: Equal<
  FerretsApiAtBase,
  Omit<
    FerretsApi,
    | 'trashPaths'
    | 'worktreeTrashCandidates'
    | 'checkWorktreeTrash'
    | 'trashWorktree'
    | 'listTrashed'
    | 'restoreWorktree'
    | 'purgeTrashed'
    | 'recordScratch'
    | 'scratchTrashCandidates'
    | 'trashScratch'
    | 'listTrashedScratch'
    | 'restoreScratch'
    | 'purgeScratch'
    | 'reading'
    | 'endedBetweenTurns'
    | 'lastResumedAt'
    | 'boundConversation'
    | 'waited'
    | 'claimTurnQuestion'
    | 'readProjectFileAsPerson'
    | 'workRule'
    | 'mayHandOver'
    | 'tellChangedRules'
    | 'scriptBehind'
  >
> = true;

test('FerretsApi is the interface it was before it was split into slices', () => {
  expect(composedIsTheBaseInterface).toBe(true);
});

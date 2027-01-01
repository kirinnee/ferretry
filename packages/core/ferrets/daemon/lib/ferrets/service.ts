import { AUTO_NAMES_NOTHING, AUTO_NO_CHOOSER, AUTO_NO_PREVIEW } from './auto-words.ts';
import { reserveForLogin } from './login-owned-env.ts';
import { machineStartRefusal } from './machine-start-hold.ts';
import {
  queuedOf,
  queueableFor,
  requestOf,
  sameLaunchIdentity,
  type QueuedLaunchIdentity,
  type StartLine,
} from './start-line.ts';
import { posix } from 'node:path';
import { canonicalFolder, canonicalHome } from './folder-spelling.ts';
import { FerretFolderGuard } from '../worktrees/ferret-folders.ts';
import { ASK_KINDS, type AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { secretReferencesIn, type ChildEnvironment, type VaultApi } from '@ferretry/core-vault/contract';
import type { FencedPath, HookDecision, InstructionEntry } from '@ferretry/kernel/contract';
import { ApiError, isFerretCredentialName } from '@ferretry/kernel/contract';
import { applicableInstructions } from './launch-sections.ts';
import type { LaunchBasis } from './launch-basis.ts';
import { err, type Instant, ok, type Result } from '@ferretry/std';
import { harnessFacts, openHarness, openReading } from './harness-facade.ts';
import {
  type DecidedFast,
  decideResume,
  decideStart,
  launchDetails,
  launchFastOf,
  launchOptions,
  movedLaunchOptions,
  unusedCompactAtDetails,
} from './launch-options.ts';
import { rulesReadOf } from './changed-rules.ts';
import { launchRecordOf, type LaunchFileSize } from './launch-record.ts';
import { collectLaunchParts, harnessProgram, prepareLaunchHome, type PreparedLaunch } from './launch-preparation.ts';
import { launchCredentials } from './launch-credentials.ts';
import type { FerretsCore } from './core.ts';
import { readLaunchFacts, type SessionLaunchReads } from './launch-facts.ts';
import { compactAt, setCompactAt } from './compact-at.ts';
import { agentControl, effectiveLimits, revokeToken, turnUsage } from './insights.ts';
import { accountOf, repointRuntime, runtimeRecords, withRuntimeModel } from './runtime-records.ts';
import { lastSnapshot, prompt, turnObserved, turnPassed, turns } from './turns.ts';
import { endOfExit } from './exit-cause.ts';
import { FAILED_ENDS, tellCarried } from './end-rules.ts';
import { type CauseLedger, DAEMON_ACTOR, reviveActorOf, reviveReason, startActorOf } from './causes.ts';
import type { CauseActor } from '../../../contract/causes.ts';
import { createLoginEnded, type LoginEnded } from './login-ended.ts';
import { KeyedSerialExecutor } from './serial.ts';
import { START_ASKER_REFUSAL, START_ASKERS } from './start-askers.ts';
import { MAX_GIT_TEXT, workBranchOf } from './work-branch.ts';
import { typePointer } from './pointer-retry.ts';
import type { SerialExecutor } from '../ports.ts';
import { claimConversationLease, conversationLeaseGuard } from './conversation-lease-guard.ts';
import type { FerretLaunchLeases } from './launch-leases.ts';
import { type FollowedRecordChange, withFollowedConversation } from './followed-record.ts';
import { withLaunch } from './launch-evidence.ts';
import { beforePane, type LaunchGuard, type LaunchSteps, paneOpened, paneVariables, released } from './launch-steps.ts';
import { behindGitSettings, paneEnvironment, partEnvironment, pathBehindShell } from './pane-env.ts';
import type { SessionCutOffMark } from '../tokens/cut-off-mark.ts';
import { type BoundRemote, type MachineSeat, resumeOnMachine, startOnMachine, stopOnMachine } from '../remote/index.ts';
import { ambiguousAgentAddressMessage, resolveAgentAddress } from '../../../contract/agent-address.ts';
import { withEffectiveSecureBrowser } from './secure-browser.ts';
import { relocatedRefusal, unpackRelocated, conversationForLaunch } from './start-conversation.ts';
import {
  type FerretBirth,
  FerretTitleSchema,
  hasLocalFolder,
  LaunchRefusal,
  type LaunchOrigin,
  birthOf,
  launchIsFenced,
  originIsAgent,
  SAY_NOTHING,
  RUNTIME_START_DEADLINE_MS,
  START_EXPLAINED_MAX,
  type RunnerKey,
  runnerDeliveryFailure,
} from '../../../contract/index.ts';
import type {
  FerretChangedPayload,
  FerretEndCause,
  FerretHarness,
  FerretReading,
  ConversationImport,
  FerretTurnAuthor,
  FerretTurnDocument,
  FerretTurnWritten,
  FerretFileDoor,
  FerretTurns,
  FerretPrompt,
  MoveFailure,
  MoveOptions,
  AgentJob,
  StoppedAgentJobs,
  ResumeOptions,
  FerretStartedPayload,
  FerretId,
  FerretRecord,
  FerretRuntimeRecord,
  FerretRuntimeRename,
  RunnerExit,
  FerretAddress,
  FerretsApi,
  FerretState,
  FerretSummary,
  Harness,
  HarnessHistorySource,
  HarnessKey,
  LaunchPart,
  LaunchPartSource,
  OpeningAttachmentsSource,
  ConversationStageSource,
  LaunchSpec,
  LoginCredentialAnswer,
  LoginAccount,
  MachineCredentialAnswer,
  FerretWorkBranch,
  ManagedWorktreeSummary,
  PackId,
  Runner,
  RunnerHandle,
  LoginStartResolution,
  RuntimeStartResolution,
  Sitrep,
  SitrepLine,
  TurnUsage,
  SitrepLineSource,
  StartChoice,
  StartChooseInput,
  StartPreview,
  StartDecideInput,
  StartFailure,
  LaunchRecord,
  RulesRead,
  StartOptions,
  StartRequest,
} from '../../../contract/index.ts';
import type { CompactAt } from '../../../contract/view/compact-at.ts';
import { claimStartName, displayAgentName, type SessionNameClaims } from '../names/session-names.ts';
import { formatSessionTitle, normalizeCallsign } from '../names/policy.ts';
import { type RenameRefusal, RENAME_HTTP, RENAME_REFUSALS } from './rename-refusals.ts';
import { CalledOffByStop, StopFirst } from './stop-first.ts';
import { StopListeners } from './stop-listeners.ts';

export { RENAME_HTTP, type RenameRefusal };
import type { SystemCallsignPrefix } from '../protocol/system-callsigns.ts';
import {
  diedParked,
  FerretDetailsSchema,
  FerretRecordSchema,
  REAL_HARNESS_REFUSED,
  StartRefusalCodeSchema,
  TranscriptProvenanceSchema,
  type FerretDetails,
} from '../../../contract/index.ts';
import { effectiveMode, type FerretRegistry, type FerretFilter } from '../registry/registry.ts';
import { launchMode } from '../session/peers/fleet.ts';
import { STOP_UNCONFIRMED, withStampedLabel } from './restart-guards.ts';
import { type FerretMarks, ferretMarker } from '../agent-pins/view.ts';
import { defaultHarnessKey } from './default-harness.ts';
import { stageConversation } from './stage-conversation.ts';
import { FILES_NOT_KEPT, type FirstMessageKept, firstMessageKept, startExplanation } from './start-explanation.ts';
import { type FirstMessage, handFirstMessage } from './unsent-first.ts';
import { untypedStart, type UntypedStart } from './untyped-start.ts';
import { chooseRunner, noteRunnerFallback } from './runner-choice.ts';
import { runnerRefusal } from './runner-refusal.ts';
import { resumeUnderCutOff } from '../session/resume/cut-off.ts';
import { resumeTurnAuthor } from '../session/resume/policy.ts';
import type { LaunchGate } from '../session/resume/types.ts';
import type { SessionId } from '../session-id.ts';
import type { SessionEffectAdmission } from '../session/effects/types.ts';
import type { StartAdmission } from './start-admission.ts';
import { SessionMoveError } from '../runtime/mounts/session-move.ts';
import type { AgentControl, LimitsFile } from '../../../contract/index.ts';
import { type FerretTokenDirectory, issueToken, type TokenEntry } from '../tokens/tokens.ts';
import type { SessionSpawnRequest } from '../session/provenance/types.ts';
import {
  type LaunchEnvironmentRecord,
  modeSwitchDefaults,
  recordedSwitches,
  sessionModeSwitch,
  subFerretSwitch,
} from '../agent-control/launch-environment.ts';
import { STATE_HOME_UNRESOLVED, stateHomeSentence } from '../route-security/state-home.ts';

/**
 * THE FERRETS PORT (§2.2): who each ferret is and its state, and the launch pipeline. Starting and stopping are
 * done by a harness plugin through a runner; this asks `start.decide` takers first, then the harness, with the
 * Vault's child environment and what `launch.parts` takers add. Identity, lineage and the token are decided here.
 *
 * Order of a start (today's `session/lifecycle` service, reduced to the 5.0 kinds): mint the id, claim the name,
 * check the folder, ask `start.decide`, issue the token and record `starting` (so a crash leaves a record a resume
 * can find), then hand the harness its launch; on success the record is `working` with its runner handle, on any
 * failure `stopped` with its token revoked.
 */

/** The most open asks a sitrep names as blockers: one page of the owner-facing list, never a ferret's whole board. */
const SITREP_BLOCKERS_MAX = 50;
/** What a ferret can wait for: every kind but a topic, named in the query so that many topics never push a blocker out of the page. */
const BLOCKER_KINDS = ASK_KINDS.filter(kind => kind !== 'topic');
/** Today's launch variables: the ferret's own bearer and id, read by `fy` inside the pane. */
const FERRET_TOKEN_VARIABLE = 'FY_SESSION_TOKEN';
const FERRET_ID_VARIABLE = 'FY_SESSION_ID';
export { MEDIA_FOLDER_VARIABLE, QUESTION_FILE_VARIABLE } from './session-stores/pane-files.ts';

/** The reason a stop records when its caller gave none (today's lifecycle `defaultStopReason`). */
const DEFAULT_STOP_REASON = 'stopped by client';

/** Everything the service reaches outside its own memory. The daemon half binds these to kernel ports. */
export interface FerretsPorts {
  /** Kernel's shared read-only opinion; absent or unknown does not hold a start. */
  machineHold?(): import('@ferretry/kernel/contract').MachineHold | undefined;
  readonly mutationAllowed?: (ferret: FerretId) => void;
  /** Resolves once the held ferret records are loaded (a read before then would see no ferret). */
  ready?(): Promise<void>;
  /** Whether the held records have finished loading AND every one was read whole: a synchronous flag, `false` until the load settles (never waits). Unbound: it is. */
  wholeRoster?(): boolean;
  /** An archived ferret's summary, read by id from its own documents (CORE-21); a read never brings it back. */
  archived?(ferret: FerretId): Promise<FerretSummary | undefined>;
  /** An archived ferret's record, read by id from its own documents; `undefined` when it is not archived, purged or unreadable. */
  archivedRecord?(ferret: FerretId): Promise<FerretRecord | undefined>;
  /** What an id or a name addresses among the ARCHIVED ferrets (asked only when no held ferret answers). */
  archivedAddress?(reference: string): FerretAddress;
  now(): Instant;
  /** A fresh, server-minted ferret id; a request never names one (today's `TimeSessionIdFactory`). */
  newId(): FerretId;
  /**
   * The callsign claim ledger (`names.json`): a start and a rename take their name through it. Unbound, names are
   * checked against the running fleet alone.
   */
  claims?: SessionNameClaims;
  /** Issues the callsign of a session Ferretry starts itself; unbound, none can be issued. */
  systemCallsign?(prefix: SystemCallsignPrefix): Promise<string>;
  /** A name nobody running holds, when the request named none. */
  newName(taken: (name: string) => boolean): string;
  save(record: FerretRecord): Promise<void>;
  saveTokens(entries: readonly TokenEntry[]): Promise<void>;
  /**
   * The ONE per-ferret mutation queue the whole daemon shares (`SessionFiles.serial`): a start, a stop, a resume and a
   * token cut-off run on it, so a lifecycle launching the same ferret is never interleaved with them. Unbound only in a
   * unit fixture, which gets a queue of its own.
   */
  serial?: Pick<SerialExecutor, 'run'>;
  /**
   * The ONE in-memory launch gate the daemon shares (`SessionFiles.launchGate`): every launch this service makes (a start
   * or a resume) is registered in it from before the pane is asked for until the launch has settled, success or failure, so
   * the lifecycle's stop wait and the interrupted-launch reconciler see THIS process's launches. Unbound only in a unit
   * fixture, where nothing is registered.
   */
  launches?: Pick<LaunchGate, 'register'>;
  /**
   * The session document's half of the owner's cut-off (`credentialRevoked`), kept in step with the token directory's:
   * a ferret is cut off when EITHER says so, and a cut-off or a restore is written to BOTH. Unbound only in a unit
   * fixture, where the token directory alone is the fact.
   */
  cutOffMark?: SessionCutOffMark;
  /**
   * Whether the ferret's session document says its last stop was never confirmed (`kill_failed`): its old pane may
   * still be alive, so a resume refuses until a stop succeeds (`restart-guards.ts`). A read that fails rejects, and the
   * resume refuses. Unbound only in a unit fixture, where no document says so.
   */
  stopUnconfirmed?(ferret: FerretId): Promise<boolean>;
  /**
   * Whether the project holding `folder` asks for secure browsing by default (Projects' `browser.secure`). Every start asks it
   * (`secure-browser.ts`); unbound, no project asks. A read that throws refuses the start: it cannot tell, so it does not
   * guess "not secure".
   */
  projectSecureBrowser?(folder: string): Promise<boolean>;
  harness(key: HarnessKey): Harness | undefined;
  harnessKeys(): readonly HarnessKey[];
  runner(ferret: FerretId): Runner | undefined;
  /**
   * The runner a NEW ferret will be stamped with, by its key, before any record names it ({@link runner} answers only for a
   * recorded ferret). Unbound only in a unit fixture: a start then asks no runner whether it can run.
   */
  runnerFor?(key: RunnerKey): Runner | undefined;
  decide(input: StartDecideInput): Promise<HookDecision>;
  /**
   * Which harness and login a runtime starts with (Runtimes' `runtime.start`). Unbound only in a unit fixture; the daemon
   * always binds it, and with no provider it answers a refusal, so a runtime-named start never launches signed out.
   */
  runtimeStart?(runtime: string, harness?: string, mode?: 'auto' | 'interactive'): Promise<RuntimeStartResolution>;
  /** Why a start naming this model on this runtime is refused (the runtime does not serve it), or `undefined`. Unbound in a unit fixture. */
  modelRefusal?(runtime: string | undefined, model: string | undefined): Promise<string | undefined>;
  /** The model this runtime starts on when a start names none, or `undefined` when it cannot say. Unbound in a unit fixture. */
  defaultModel?(runtime: string): Promise<string | undefined>;
  /**
   * The machine's default runtime, or `undefined` when it has none (Runtimes' `runtime.start`, `defaultRuntime`). A start
   * that names no runtime, login or harness starts on it. Unbound in a unit fixture: such a start is then as it was.
   */
  defaultRuntime?(): Promise<string | undefined>;
  /**
   * Which runtime, model and effort a start that asked Ferretry to choose (`auto: true`, no runtime) runs on (Packs'
   * `start.choose`). Unbound only in a unit fixture; the daemon always binds it, and with no provider it answers a refusal,
   * so an `auto` start is never put on the machine's default runtime.
   */
  chooseStart?(input: StartChooseInput): Promise<StartChoice>;
  /** The sentence shown BEFORE such a start (Packs' `start.choose`, `preview`): reads only, from the same reading as the choice. */
  previewStart?(input: StartChooseInput): Promise<StartPreview>;
  /**
   * Whether a login named WITHOUT a runtime (`--login`, or the one a stored record holds) may be spent now (Runtimes'
   * `runtime.start`, `login`): switched off or over its budget is refused. Unbound only in a unit fixture.
   */
  loginStart?(login: string, harness?: string): Promise<LoginStartResolution>;
  /**
   * Runs `fire` once after `delayMs` on the kernel clock and returns how to cancel it. It bounds Runtimes' answers
   * ({@link RUNTIME_START_DEADLINE_MS}); unbound only in a unit fixture whose answers settle, where nothing is bounded.
   */
  after?(delayMs: number, fire: () => void): () => void;
  launchParts(): readonly LaunchPartSource[];
  /** The daemon's own `PATH` (asked only when a part prepends and the pane has none of its own), the base a `pane-env` `pathPrepend` is put in front of (r9 B10). Unbound: the system folders. */
  daemonPath?(): string | undefined;
  /**
   * Said once when a launch fails on a thrown error: the STEP it was in and the error's CLASS (`Error`, `TypeError`…), nothing
   * else. A port's error can hold launch values, so its message is never passed here. Unbound in a unit fixture.
   */
  launchFailed?(step: LaunchStep, errorClass: string): void;
  /** The ONE provider that plans the files a start was given (`start -f`); unbound or none: a start that carries attachments is refused. */
  openingAttachments?(): OpeningAttachmentsSource | undefined;
  /**
   * The ONE provider that stages a past conversation's transcript (`conversation.stage`). None (Conversation off): nothing
   * is staged, and the launch still refuses a conversation the harness proves absent. The daemon always binds it.
   */
  conversationStage?(): ConversationStageSource | undefined;
  sitrepSources(): readonly SitrepLineSource[];
  instructions(): readonly InstructionEntry[];
  /** The folder fenced by the kernel's `work` root, or why not. */
  folder(path: string): Result<FencedPath, string>;
  /**
   * Binds the launch folder's identity where it is first checked (the kernel's `bindDirectory`): what it really is, and
   * whether it lies inside the state home. Unbound, the identity is not carried (a unit fixture); the daemon always binds.
   */
  bindFolder?(path: string): Promise<Result<BoundLaunchFolder, string>>;
  /**
   * The state home a folder is in (the kernel's identity fence: name, link hops, real path), `undefined` when it is in
   * none; it throws when the fence cannot be built. Asked for a start BY A FERRET, on the folder the ferret will really
   * work in (v4 `refuseStateHomeStart`). Unbound: an agent start is refused (fail closed).
   */
  stateHomeHolding?(path: string): Promise<string | undefined>;
  changed(payload: FerretChangedPayload): void;
  /** Ferrets typed into this ferret's pane (a delivery or a queued line landed): the turn watch looks again soon. */
  /** A message was typed (`text`) or handed over (no text) to the ferret's pane. */
  delivered?(ferret: FerretId, text?: string): void;
  /** A stop of this ferret is being attempted (`ferret.stopping`), before anything in it can fail. */
  stopping?(ferret: FerretId): void;
  /**
   * Keeps the ferret's last screen (`last-snapshot.txt`, today's `launcher.snapshot`) just before its pane is stopped
   * or replaced: masked, bounded, best effort. It never rejects and never holds a stop past its own bound. Unbound:
   * nothing is kept. `deadPane`: the pane is one the runner proved dead and kept, read through `Runner.deadScreen`
   * (a look never reads a dead pane); the screen goes to the same stored file and nowhere else.
   */
  lastSnapshot?(ferret: FerretId, runner: Runner, handle: RunnerHandle, deadPane?: boolean): Promise<void>;
  /** `ferret.started` (additive, D2 #12): told once a start's record is written, before its launch. */
  started?(payload: FerretStartedPayload): void;
  /** Writes a ferret's `details.json` (its start options and title). */
  saveDetails?(ferret: FerretId, details: FerretDetails): Promise<void>;
  /** A stopped ferret holds no declared wait: ended when the ferret is settled as stopped. */
  endWait?(ferret: FerretId): Promise<void>;
  /**
   * One live writer per harness conversation: every pane this service opens holds its conversation's lease from before the
   * pane exists until the ferret is settled stopped. Unbound (a unit fixture): no pane is leased.
   */
  leases?: FerretLaunchLeases;
  /**
   * What features add to every launch: one declared pane variable each (the question file, the media folder). Unbound (a
   * unit fixture): the list is sealed and empty, so a launch sets none.
   */
  launchSteps?: LaunchSteps;
  /** Appends one event to the ferret's `history.jsonl` (today's journal event shape). */
  history?(ferret: FerretId, type: string, data: Readonly<Record<string, unknown>>): Promise<void>;
  /**
   * The real path of a ferret's folder through ITS fenced `work` root (`RootHandle.realPath`); `undefined` when it
   * cannot be resolved. Unbound, no work folder is answered.
   */
  realPath?(ferret: FerretId, folder: string): Promise<string | undefined>;
  /** Where a launch records the switches it handed the pane (`instructions` reads them back). Unbound: none is kept. */
  launchEnvironment?: Pick<LaunchEnvironmentRecord, 'write'>;
  recordLaunchSecrets?(ferret: FerretId, names: readonly string[]): Promise<void>;
  /**
   * Where a launch records what the CLI RAN ON (the harness version, runtime, login and model: `launch-basis.ts`), so a
   * ferret that now needs a restart for one of them can be told apart (`outdated`). Unbound, or a write that fails: none is
   * kept and the ferret is never marked — a failed write `forget`s the PREVIOUS launch's record, so a resumed ferret is
   * never compared against what an earlier launch ran on.
   */
  launchBasis?: {
    write(ferret: FerretId, basis: LaunchBasis): Promise<void>;
    forget(ferret: FerretId): Promise<void>;
  };
  /**
   * The harness version installed now, or `undefined` when it cannot be read (a launch then records no version). `fresh` bypasses the
   * minute the daemon holds an answer for and replaces it: a launch records what it really ran on.
   */
  harnessVersion?(harness: HarnessKey, options?: { readonly fresh?: boolean }): Promise<string | undefined>;
  /**
   * Where a launch records WHAT IT LOADED (instruction sections, MCP servers, skills, instruction files, the brief) as names
   * and sizes, once the pane has started (`launch-record.json`). Unbound, or a write that fails: none is kept, and a failed
   * write `forget`s the previous launch's, so a reader never shows what an earlier launch loaded.
   */
  launchRecord?: {
    write(ferret: FerretId, record: LaunchRecord): Promise<void>;
    forget(ferret: FerretId): Promise<void>;
    /**
     * The fingerprints of Ferretry's own rules this launch gave (`rules-read.json`), so that the ferret can be told when one is reworded. They are tied to the
     * launch by its instant: where this fails, or is unbound, what an earlier launch left counts for nothing and the record's sizes are compared.
     */
    rules?(ferret: FerretId, rules: RulesRead): Promise<void>;
    /** The size of each instruction file the work folder holds (`LAUNCH_INSTRUCTION_FILES`); a missing file is absent. */
    files(ferret: FerretId): Promise<readonly LaunchFileSize[]>;
  };
  /** Where every start, stop and revive writes its cause FIRST, and "your stop sticks" is asked (unbound in a unit fixture only). */
  causes?: CauseLedger;
  /** `limits.yaml` as it is now (the kernel's config port), read fresh for every agent-control answer. */
  limits?(): LimitsFile | undefined;
  /** Ferret id → the instant the owner pinned it (`agent-pins.json`). */
  pinnedAt?(): Promise<ReadonlyMap<string, string>>;
  /** Ferret id → what a reader is told of its tags (`tags.json`). */
  tags?(): Promise<FerretMarks['tags']>;
  /** A ferret's `summary.md` (what its `signal done` wrote), or `undefined` when it has none. */
  summaryText?(ferret: FerretId): Promise<string | undefined>;
  /** A bounded text read of one file under the ferret's own fenced `work` root, or `undefined` (a refusal, a missing or non-regular file). */
  readWorkText?(ferret: FerretId, path: string, limitBytes: number): Promise<string | undefined>;
  /** The managed worktree registry's durable facts (`ManagedWorktreeService.records()`). Unbound: none. */
  managedWorktrees?(): Promise<readonly ManagedWorktreeSummary[]>;
  relocateWorktrees?(from: string, to: string): Promise<void>;
  /**
   * The moves module's flow (today's move of a session) for one ferret onto `runtime`. Its relaunch is a resume of this service
   * with `replaceLiveTerminal`. Unbound, a move answers `plugin_unavailable`.
   */
  move?(ferret: FerretId, runtime: string, options: MoveOptions): Promise<unknown>;
  /** The moves module's read of what a move must not change (`FerretsApi.moveKeep`). Unbound: not known. */
  moveKeep?(ferret: FerretId): Promise<{ readonly model: string; readonly effort?: string } | undefined>;
  /** The moves module's read of the agent's own background jobs (the Warden's, through its port). Unbound: none. */
  agentJobs?: {
    blocking(ferret: FerretId): Promise<readonly AgentJob[]>;
    stop(ferret: FerretId, stillMay: () => Promise<boolean>): Promise<StoppedAgentJobs>;
  };
  /**
   * The ferret's private session folder on the internal `sessions` root and its spawn stamp (U2). Unbound, neither
   * is done and a launch goes on as before.
   */
  session?: FerretSessionPort;
  /**
   * Additive (U4): the prompt state the turn watch recorded in the ferret's state document, already masked inside one
   * `Redaction.read` (`FerretsApi.prompt`). Unbound: nothing is asked.
   */
  promptState?(ferret: FerretId): Promise<FerretPrompt>;
  /**
   * The ferret's stored last screen (`last-snapshot.txt`), MASKED AGAIN with the Vault's values now; `undefined` when
   * there is none, it cannot be read or it cannot be masked. Unbound: no stored screen is answered.
   */
  storedLastSnapshot?(ferret: FerretId): Promise<string | undefined>;
  /**
   * The environment the named login defines for `harness` (`LoginKind.env` of the kind that holds it): literal settings
   * and `${secret:NAME}` references, never a value read from the Vault. An error is a sentence for the owner (no such
   * login, or none can be read) and refuses the start as `login_unavailable`; it never quotes a port error, which can
   * sit beside a credential. Unbound: a login contributes no environment.
   */
  loginEnv?(login: string, harness: HarnessKey): Promise<Result<Readonly<Record<string, string>>, string>>;
  /**
   * What Ferretry sets so the harness is SIGNED IN on the named login (`LoginKind.launchEnvironment`): for a Claude
   * sign-in kept in Ferretry's store, the variable that points Claude at that store. Not what the login file declares
   * (that is {@link loginEnv}). An error is a sentence and refuses the start as `login_unavailable`: no pane starts
   * signed out. Unbound: none.
   */
  loginLaunchEnv?(login: string, harness: HarnessKey): Promise<Result<Readonly<Record<string, string>>, string>>;
  /**
   * The two account ids the named login signs the harness in as (`LoginKind.account`), asked at a resume only so a harness can
   * make the conversation that account's own. `undefined` (or a throw) when they cannot be read. Unbound: none.
   */
  loginAccount?(login: string, harness: HarnessKey): Promise<LoginAccount | undefined>;
  /**
   * The login's sign-in FILE for `harness` (`LoginKind.credential` of the kind that holds it): a kernel-shared credential
   * the harness links into its home (`LaunchSpec.credential`), `none` when the login arrives as environment, or one
   * sentence when the file cannot be used. `unavailable` refuses the start as `login_unavailable` BEFORE a token or a pane
   * exists, so no ferret starts signed out. Asked on every launch (start, resume, revive): a credential is minted per
   * launch and never kept. A port that throws is `unavailable` with a fixed sentence (a Logins error can sit beside a
   * credential and is never quoted). Unbound: no credential.
   */
  loginCredential?(login: string, harness: HarnessKey): Promise<LoginCredentialAnswer>;
  /** A no-login harness's machine sign-in (`MachineCredentials`), under the same launch-only guarantees as {@link loginCredential}. */
  machineCredential?(harness: HarnessKey): Promise<MachineCredentialAnswer>;
  /** Passes a harness's `login-ended` hint to the kind that holds the login (`LoginKind.hintEnded`). Never throws, never awaited. */
  loginHint?(login: string): void;
  /** Keeps why a turn did not get into the pane opened for it (a start or a relaunch), in closed words (`untyped-start.ts`): never a pane's or an error's text. */
  untyped?(fields: UntypedStart['fields']): void;
  /** Says, in a closed word and the ferret's id only, what a resume did about a first task a refused start left owed. */
  owedFirst?(ferret: FerretId, outcome: OwedFirstTask): void;
  vault: Pick<VaultApi, 'childEnvironment' | 'stillAdmitted'>;
  asks: Pick<AsksApiV2, 'find' | 'standingItems'>;
}

/**
 * Names a login's environment may never set: the harness's own home, and every variable Ferrets owns for the launch.
 * A login defines a provider (a base URL, a token); it never moves the ferret's home or forges its identity.
 */
const LOGIN_ENV_RESERVED: ReadonlySet<string> = new Set(['HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME']);
const loginEnvAllowed = (name: string): boolean =>
  !LOGIN_ENV_RESERVED.has(name) && !name.startsWith('FY_') && !isFerretCredentialName(name);

/**
 * What a launch asks of the ferret's private session files, before the harness is asked for anything.
 *
 * `prepare` makes the ferret's folder on the `sessions` root and narrows an existing one to `0700`; a refusal stops
 * the launch, because the credential and the effect ledger would then land in a folder others can read. `stamp`
 * records WHO CAUSED the ferret (provenance) at a start, and `carry` brings that stamp forward at a resume: a start
 * that cannot record it is refused (a ferret nobody can place is the one the warden shield exists for), while a
 * resume that cannot leaves the stamp already on disk exactly as it was.
 *
 * `carry` is handed the ferret's id and NOTHING the registry says about it: the label and parent a resume restamps
 * from are the ones the ferret's own session document holds (today's `recordRelaunchProvenance`), because a move, a
 * handover or an owner's edit may have changed either there since the record was written.
 *
 * Both answer the label the stamp FORCED onto the ferret (the Warden's, for everything below it: today's
 * `resolveSpawnLabel`), or nothing when none was; the launch carries it to the ferret's record (`withStampedLabel`).
 */
export interface FerretSessionPort extends SessionLaunchReads {
  prepare(ferret: FerretId): Promise<void>;
  stamp(request: SessionSpawnRequest): Promise<string | undefined | void>;
  carry(ferret: FerretId): Promise<string | undefined | void>;
  /**
   * A start's prompt, written as the ferret's assigned task (`turns/turn-001.md`), after `prepare` and before the stamp,
   * so the ferret's session document counts the turn it already holds. Answers the pointer typed into the new pane once
   * it is up (today's `firstTurnInstruction`). Unbound: no turn document is written and nothing is typed.
   */
  assign?(ferret: FerretId, prompt: string): Promise<string>;
  /** This ferret's `attachments/` folder, named before the planner writes it. Unbound: attached starts refuse. */
  attachmentsFolder?(ferret: FerretId): Promise<string>;
  /** Additive: the ferret's file door (large files in pieces). Unbound: no large file. */
  fileDoor?(ferret: FerretId): Promise<FerretFileDoor>;
  /** A delivered attachment proved through its own scope's no-follow descriptors; no path from message text. */
  attachmentFile?(ferret: FerretId, attachmentId: string, filename: string): Promise<string | undefined>;
  /**
   * Additive: writes the planned files into the ferret's `attachments/` folder (`0700`, files `0600`) before `assign`; a bare `name`.
   */
  attach?(ferret: FerretId, files: readonly OpeningFile[]): Promise<void>;
  /** Additive: a plugin's made files into the ferret's own `media/` folder (`FY_MEDIA_DIR`), written as {@link attach} writes. */
  media?(ferret: FerretId, files: readonly OpeningFile[]): Promise<void>;
  /**
   * The effect ledger's admission of the ONE first turn a start may type (today's `turn-1` effect, keyed beneath the
   * ferret and fingerprinted by its assigned task), asked by the runner immediately before its first write into the
   * pane: `perform` types it, `settled` is a replay that types nothing, `conflict` or `unsettled` refuses. Bound
   * together with {@link settleFirstTurn}.
   */
  admitFirstTurn?(ferret: FerretId, prompt: string): Promise<SessionEffectAdmission>;
  /**
   * What a restart needs to finish a first turn it lost: the assigned task as written (turn 1), the pointer to type for it,
   * and where the `turn-1` effect stands (`unclaimed`: never begun, so nothing was typed). `undefined`: no readable turn 1.
   */
  firstTurnRecovery?(ferret: FerretId): Promise<
    | {
        readonly standing: 'unclaimed' | 'settled' | 'unsettled' | 'conflict';
        readonly prompt: string;
        readonly instruction: string;
      }
    | undefined
  >;
  /** A resume goes past a first turn that was never typed: written down before the launch, so its page can still show and send it. */
  leaveFirstTurn?(ferret: FerretId, prompt: string): Promise<void>;
  /** The first turn a resume left ({@link leaveFirstTurn}) and where its effect stands now; `undefined`: none was left. */
  firstTurnLeft?(ferret: FerretId): Promise<FirstMessage | undefined>;
  /** The first turn landed: its effect is settled, so a replay of this start never types it again. */
  settleFirstTurn?(ferret: FerretId, prompt: string): Promise<void>;
  /**
   * A revive's new turn (today's revive, U3): the numbered turn document (`turns/turn-NNN.md`, its author beside it as
   * `turn-NNN.by.json`) written durably, the completion markers a previous turn left (`done`, `needs-help`,
   * `process-exit`) cleared, and the session document's turn counter saved — all BEFORE the relaunch, in today's
   * order. Answers the pointer to type into the new pane, or `undefined` when the revive invents no turn (an
   * interactive ferret resumed with no message). Every attempt takes a fresh number, after the higher of the counter
   * and the documents on disk; only a turn written but never counted, whose words and author are exactly the new ones,
   * is handed over again as it is (proved in place).
   */
  revive?(ferret: FerretId, request: ReviveTurnRequest): Promise<ReviveTurn | undefined>;
  /** The ferret's turn documents, oldest first (`FerretsApi.turns`). */
  turns?(ferret: FerretId, options: { readonly strict: boolean }): Promise<readonly FerretTurnDocument[]>;
  /**
   * Additive (ruling #45, today's `writeQueuedPayload`): writes a message too long to type into a busy pane to THIS
   * ferret's own `channel/queued-<send id>.md` (durably, `0600`, through a temporary file, so an agent that opens it the
   * instant it is told never reads half of it; the same id rewrites the same file) and answers its absolute path. An
   * absent or out-of-grammar `sendId` takes a fresh id. Written before any key, so it is the message's only copy if the
   * transport then goes wrong. Unbound: a long queued message is refused, never typed inline.
   */
  queued?(ferret: FerretId, payload: string, sendId?: string): Promise<string>;
  /** Additive: the message {@link queued} filed under `sendId`, or `undefined` when there is none or it cannot be read. */
  readQueued?(ferret: FerretId, sendId: string): Promise<string | undefined>;
  /**
   * Additive (#45 BG-051, `FerretTurns.write`): the next numbered turn document of THIS ferret, written durably with its
   * author beside it and counted, as a revive's turn is. Answers its number and absolute path.
   */
  writeTurn?(ferret: FerretId, document: string, by?: FerretTurnAuthor): Promise<FerretTurnWritten>;
  /** Additive (#45 BG-051, `FerretTurns.clearMarkers`): clears the completion markers a previous turn left. */
  clearMarkers?(ferret: FerretId): Promise<void>;
  /**
   * The absolute folders of THIS ferret's own session folder its agent may read without asking
   * (`FERRET_READABLE_FOLDERS`, today's `handoffFolders`), handed to the harness as `LaunchSpec.readable`. Unbound:
   * nothing is pre-allowed.
   */
  readable?(ferret: FerretId): Promise<readonly FencedPath[]>;
  /**
   * Records (or, for `undefined`, drops) the ferret's own compaction choice in its session config, keeping every other field
   * and writing atomically. The value reaching it has already been parsed by the service.
   */
  setCompactAt?(ferret: FerretId, value: 'auto' | number | undefined): Promise<void>;
  /**
   * Sets (or, for `false`, takes off) the `stalled` health mark in the ferret's state document under the storage's locked
   * read-modify-write, changing no other field. Answers whether the document changed.
   */
  markStalled?(ferret: FerretId, stalled: boolean): Promise<boolean>;
  /**
   * Sets (`ended`) or clears (`restored`) the `login_ended` status in the ferret's state document under the storage's
   * locked read-modify-write, changing no other field. Answers whether the document changed.
   */
  markLogin?(ferret: FerretId, mark: 'ended' | 'restored'): Promise<boolean>;
  /**
   * Re-points the session config's `agent` and `command[0]` from the old runtime to the new one under the storage's
   * locked read-modify-write, keeping every other field. Answers whether the config named the old runtime (and so moved).
   */
  repointRuntime?(ferret: FerretId, rename: FerretRuntimeRename): Promise<boolean>;
  /**
   * Additive (structured questions): THIS ferret's `question-asked.json` as the hook left it (raw text, bounded) and its
   * modification time; `undefined` when absent, unreadable or over the bound. Reads only. Unbound: no question is seen.
   */
  askedQuestion?(ferret: FerretId): Promise<{ readonly payload: string; readonly writtenAt: Instant } | undefined>;
  /** A failed stop fences runtime input until a later stop confirms the pane is gone. Written while the mutation queue is held. */
  recordStop?(ferret: FerretId, outcome: 'failed' | 'confirmed', reason: string, handle?: string): Promise<void>;
  /** The pane handle a failed stop kept (`kill_failed`), so a later stop can stop through it after a watcher settled. */
  fencedHandle?(ferret: FerretId): Promise<string | undefined>;
  /**
   * Port-only (not on the contract): whether a ferret started under `parent` would be stamped into the Warden's
   * lineage, decided from the SAME source and rule the start's stamp uses (the session documents, `resolveWardenLineage`),
   * not from the registry summary, which does not carry the stamp. Throws when the documents cannot be read; the caller
   * refuses then. A session port that binds `stamp` must bind this too: `FerretsService.inWardenLineage` rejects (fails
   * closed) when it is absent, never answering `false`. With no session port at all the stamp is not written either, so
   * there is no lineage to ask.
   */
  inWardenLineage?(parent: FerretId): Promise<boolean>;
}

/** One file of a start's opening attachments, as the ferret's `attachments/` folder holds it. */
export interface OpeningFile {
  readonly name: string;
  /** A bare folder name inside `attachments/` that holds the file (a send's per-attachment folder); none for a start's. */
  readonly folder?: string;
  readonly contents: Uint8Array | string;
}

/** The optional tail of a launch (internal, not a contract): a start's opening files, a revive's carried-turn callback. */
/** A launch folder as it was when it was first checked: re-verified as the last step before the harness is asked to start. */
export interface BoundLaunchFolder {
  /** The folder is (or is reached through a link into) the daemon's state home: an agent never starts there. */
  readonly insideStateHome: boolean;
  /** The directory the launch will really be in, every link resolved (what `start.decide` judges WHERE by). */
  readonly realPath?: string | undefined;
  /** Ok while it is still the folder that was checked (same directory, same side of the state home); never throws. */
  verify(): Promise<Result<void, string>>;
}

interface LaunchExtras {
  readonly prepared?: PreparedLaunch;
  readonly bound?: BoundLaunchFolder | undefined;
  readonly attached?: readonly OpeningFile[] | undefined;
  readonly carried?: ResumeOptions['onCarried'] | undefined;
  readonly notInWardenTree?: true | undefined;
  readonly fast?: DecidedFast | undefined;
  readonly relocated?: StartRequest['relocated'];
  /**
   * A resume of a ferret whose start was refused (`start_failed`, no pane ever kept): its assigned task may still be owed.
   * Only a hint — `firstTaskOwed` proves it against the record and the effect ledger before anything is typed. The message itself: a person
   * asked for it by name ({@link ServiceResumeOptions.sendFirst}).
   */
  readonly owesFirst?: 'refused' | 'stopped' | FirstMessage | undefined;
}

/** What a revive's turn is made from: the message (none: the mode's default), the ferret's mode and who asked. */
export interface ReviveTurnRequest {
  readonly message?: string;
  readonly mode: 'auto' | 'interactive';
  readonly by?: FerretTurnAuthor;
}

/** A revive's turn, written: its number and the one line typed into the new pane so the agent reads it. */
export interface ReviveTurn {
  readonly turn: number;
  /** The absolute path of the numbered document the agent is pointed at. */
  readonly file: string;
  readonly instruction: string;
}

/** What a launch types into the new pane once it is up: a start's assigned task, or a revive's new turn. */
type PendingTurn =
  | {
      readonly kind: 'first';
      readonly prompt: string;
      readonly instruction: string;
      /** A resume that was refused before its first task was ever typed: the person's message of its own follows the task, once. */
      readonly afterwards?: ReviveTurnRequest;
      /** Typed by a resume that was refused first (said once in the log), not by a start. */
      readonly owed?: true;
    }
  | { readonly kind: 'revive'; readonly turn: ReviveTurn };

/**
 * What a restart did about one ferret's possibly lost first task: `typed` it, `failed` to (the admission or the pane refused),
 * found it `settled` already, `begun` and never settled (never typed again), `too-old`, `not-first` (a resume, revive or
 * fork), `unreadable` (the read threw), `no-task` (no first task of the start's own to recover: none, a later turn, or a turn
 * with an author), `stopping` (a stop was seen before the write boundary, nothing typed), `not-running` (the
 * record is gone or is neither `working` nor `idle`), `no-pane` (no pane to type into), or `unavailable` (no recovery port
 * bound).
 */
export type FirstTaskRecovery =
  | 'typed'
  | 'failed'
  | 'settled'
  | 'begun'
  | 'too-old'
  | 'not-first'
  | 'unreadable'
  | 'no-task'
  | 'stopping'
  | 'not-running'
  | 'no-pane'
  | 'unavailable';

/** What a resume did about the first task a refused start left owed (closed words: never the task, never a path). */
export type OwedFirstTask = 'typed' | 'failed' | 'begun' | 'doubt' | 'stopped-by-hand' | 'ran-before';

/** Whether a delivery that failed may have typed its line: it was not confirmed, or failed in no known way (a terminal that broke after the first key). Every other kind proves that nothing was typed. */
const mayHaveTyped = (error: unknown): boolean => {
  const kind = runnerDeliveryFailure(error)?.kind;
  return kind === undefined || kind === 'unconfirmed';
};

const AFTER_FIRST_NOT_HANDED =
  'the ferret started and has its first task, but this message was not handed to it; send it again';
const NO_FIRST_MESSAGE = 'its first message does not wait any more: it was sent, or thrown away';
const FIRST_CALLED_OFF =
  'it was stopped or restarted before its first message was typed; the words are kept on its page until they are sent';
const FIRST_NOT_NOW = 'its first message could not be typed just now, so it is still not sent; try again in a moment';
const FIRST_UNSURE = 'nothing proved that its first message arrived; look in the chat before you send the words again';
const STOPPED_BEFORE_TYPED =
  'it was stopped or restarted before this message was typed, so nothing was typed; send it again';
const AFTER_FIRST_TYPED =
  'the ferret started and has its first task, but this message may be waiting in its input box; look at its input box';

/** How long after the LAUNCH a restart may still finish a first turn the ledger never began (the harness start-up is seconds; a crash and a restart are minutes). */
const FIRST_TURN_RECOVERY_WINDOW_MS = 15 * 60_000;

/** The ledger did not admit the first turn's write; thrown from `beforeWrite`, so the runner types no key. */
class FirstTurnNotPerformed extends Error {}

/**
 * Today's start-failure endings (the session lifecycle's `FIRST_TURN_NEVER_RAN` / `FIRST_TURN_MAYBE_RAN`),
 * word for word: what a start whose pane died while its harness was still starting says of its first turn.
 */
const FIRST_TURN_NEVER_RAN = '; its first turn was never run, so start a new session rather than reviving this one';
const FIRST_TURN_MAYBE_RAN = '; its first turn may not have run, so start a new session rather than reviving this one';
/** The fixed sentence when the harness has no explanation of its own: the pane's own words are never quoted. */
const STARTUP_EXITED = "the ferret's pane exited while its harness was still starting";

/** How long a runner may take to say whether it can start a ferret now ({@link Runner.unavailable}); later is "not blocked". */
const RUNNER_UNAVAILABLE_DEADLINE_MS = 2_000;

/** What `start.failed` says when a detached launch threw: fixed words, never the port's own error text. */
const DETACHED_LAUNCH_FAILED = 'the launch failed after the start was answered';
/** What a start that could not be put in the start line says: the ferret is settled stopped and nothing launched. */
const QUEUE_UNAVAILABLE = 'the machine is full and this start could not be put in line, so it did not start';
/** A re-pointed waiting record is not the identity whose launch facts were checked; it needs a new start. */
const QUEUED_IDENTITY_CHANGED =
  'its runtime, harness or login changed while it waited to start, so it did not start; ask again';

/** Tells a resume's caller what it decided; a caller's own failure there never changes the resume. */
function tellDecided(options: ServiceResumeOptions | undefined, disposition: 'running' | 'relaunching'): void {
  try {
    options?.decided?.(disposition);
  } catch {
    // The caller's bookkeeping; the resume goes on as decided.
  }
}

const failed = (code: StartFailure['code'], reason: string): Result<never, StartFailure> =>
  err({ code, reason } as StartFailure);

/**
 * A `start.decide` taker's `no` as a start failure. The taker's `code` is read through Ferrets' own closed list; an
 * unknown one (or none) is a plain `refused`, never passed through.
 */
const refusedBy = (decision: { readonly reason: string; readonly code?: string }): Result<never, StartFailure> => {
  const code = StartRefusalCodeSchema.safeParse(decision.code);
  return failed(code.success && code.data !== 'fast_unverified' ? code.data : 'refused', decision.reason);
};

/** The closed list of places a launch can throw from: what the one log line of a failed launch names. */
type LaunchStep = 'session' | 'runner' | 'prepare' | 'runner-start' | 'pane-open' | 'history' | 'first-turn' | 'revive';

/** A start as the owner is shown it before they say yes: what it would run on, and the request that runs it. */
export interface SettledStart {
  readonly request: StartRequest;
  readonly runtime?: string;
  readonly login?: string;
  readonly model?: string;
  readonly effort?: string;
  /** Whether it asks before a risky step; absent when its harness can not say. */
  readonly asksFirst?: boolean;
  /** Nobody named the login: at the press it may be another one that serves the same model. */
  readonly open: boolean;
}

/** The harness and login a runtime launches with, as Runtimes resolved them. */
type RuntimeAccount = Pick<Extract<RuntimeStartResolution, { ok: true }>, 'harness' | 'login' | 'model' | 'runtime'>;

/** The record signed in on `login` (none: a harness signed in on the machine itself): the one login a launch reads. */
function withLogin(record: FerretRecord, login: string | undefined): FerretRecord {
  const { login: _before, ...rest } = record;
  return login === undefined ? rest : { ...rest, login };
}

/** A valid ferret id that is never minted (minted ids are `<base36>-<8 hex>`): the harness is asked for its home. */
const PROBE_FERRET = 'home-probe' as FerretId;

export type { ResumeTarget, ServiceResumeOptions } from './resume-options.ts';
import type { ResumeTarget, ServiceResumeOptions } from './resume-options.ts';

/** Why a resume that found the ferret no longer in the state its caller expected was refused (W2-a). */
/** The sentence when the harness's own question about a resume could not be answered: never read as a yes. */
const RESUME_UNJUDGED =
  'Ferretry could not check whether this conversation can be resumed, so it was not stopped. Nothing was changed.';

const NO_LONGER_OWED = 'it is no longer owed this resume: it was stopped, resumed or ended by something else first';

/**
 * A relaunch's conversation is proved absent, so a new one was started: fixed text naming BOTH causes, which the daemon
 * cannot tell apart (Claude's `--session-id` is recorded before a word is written, so a pane that died at once left none).
 */
export const CONVERSATION_NOT_FOUND =
  'Your earlier conversation could not be resumed: this machine has no transcript of it (the earlier launch may have ended before anything was said in it, or the ferret was moved from Ferretry 4 and left its old chats behind), so this is a NEW conversation and you remember nothing from before it. Your assigned task is turn-001.md in the same folder as the turn file below: read it and the turns after it before you go on.';

/**
 * What a relaunch typed ahead of its turn when it had NO conversation to resume: the machine never recorded which one was
 * the ferret's (a Codex ferret stopped before its launch provably wrote a rollout, see `withProvedConversation`; a v4
 * ferret whose rollout v4 never found was converted without one), so a new one was started and the agent is told it
 * remembers nothing. Fixed text.
 */
export const CONVERSATION_UNKNOWN =
  'Your earlier conversation was not resumed: this machine never recorded which conversation was yours (a Codex ferret, or one moved from Ferretry 4, can be without one), so this is a NEW conversation and you remember nothing from before it. Your assigned task is turn-001.md in the same folder as the turn file below: read it and the turns after it before you go on.';

/** A launch asked before the features finished registering what it hands the pane (insurance: boot seals right after). */
export const LAUNCH_STEPS_UNSEALED =
  'the ferret was not started: the daemon had not finished setting up what a launch hands a pane';

/** What one launch attempt found that its caller must say (filled in by `launchAttempt`). */
interface LaunchSaid {
  /** Set by a START: a conversation it names that the harness proves absent REFUSES the launch instead of starting a new one. */
  requireConversation?: true;
  /** The conversation the launch was to resume, which the harness proved it does not have: a new one was started. */
  conversationNotFound?: string;
  /** A resume that had no conversation to resume at all (none was ever recorded): a new one was started. */
  conversationUnknown?: true;
  /** It never ran, and its first message was left unsent or thrown away: there is no conversation to miss and nothing to go on with. */
  neverRan?: true;
  /** The harness's own sentence for a first turn that failed to start ({@link Harness.startFailure}), when it fits the cause. */
  explained?: string;
  /** A conversation that came from another machine, unpacked into this ferret's own home before the pane opens. */
  relocated?: StartRequest['relocated'];
}

class ResumeRefusal extends Error {
  constructor(readonly failure: StartFailure) {
    super(failure.reason);
  }
}

export class FerretsService
  implements Omit<FerretsApi, 'start' | 'reserve' | 'reservationOf' | 'reservationsWith' | 'stop'>
{
  private readonly worktreeFolders = new FerretFolderGuard();
  /** The latest launch of each ferret, so a slow harness-version read of an EARLIER launch never overwrites a later launch's record. */
  private readonly launchEpoch = new Map<FerretId, number>();
  /** Who hears a pane being let go, and why (a feature subscribes; see `stop-listeners.ts`). */
  readonly stopListeners = new StopListeners();
  private readonly stopFirst = new StopFirst();
  /** Ferrets whose last relaunch failed because the new program ENDED at its start (read once by the move). */
  private readonly endedAtStartOf = new Set<FerretId>();
  /** Whether the last relaunch of `ferret` failed because its new program ended at its start; reading clears it. */
  endedAtStart(ferret: FerretId): boolean {
    return this.endedAtStartOf.delete(ferret);
  }
  /** Ferrets whose unsent first message is being handed over at this moment. */
  private readonly handing = new Set<FerretId>();
  async withWorktreeMove<T>(folder: string, move: () => Promise<T>): Promise<T> {
    return await this.worktreeFolders.move(folder, move);
  }
  /** Today's lifecycle gate: read the current record only after acquiring its key. */
  private readonly serial: Pick<SerialExecutor, 'run'>;
  /** Details writes serialize separately: lifecycle operations hold serial while writing details. */
  private readonly detailsQueue = new KeyedSerialExecutor();
  /** Stamps the pin and the tags: the same summary with the same marks answers the same object (R501: the fleet read reuses its body). */
  private readonly marker = ferretMarker();

  /** What the members that live outside this file (`runtime-records.ts`, `compact-at.ts`, `turns.ts`, `insights.ts`) read. */
  readonly core: FerretsCore;

  /** The guards the service owns (the conversation lease): never registered by a feature, so they run innermost. */
  private readonly builtInGuards: readonly LaunchGuard[];
  /** Where a ferret that lives on another machine is stopped and restarted (FT-24); bound by its feature, never by a port. */
  private remote: BoundRemote | undefined;
  /** The line a start waits in while the machine holds starts (bound once by the start-queue feature; absent: starts are refused as before). */
  private line: StartLine | undefined;
  /** Decisions this process made for waiting starts. A rebuilt line has none: its launch facts must be checked now. */
  private readonly queuedDecisions = new Map<FerretId, QueuedLaunchIdentity>();

  constructor(
    private readonly registry: FerretRegistry,
    private readonly tokens: FerretTokenDirectory,
    private readonly ports: FerretsPorts,
  ) {
    this.serial = ports.serial ?? new KeyedSerialExecutor();
    this.builtInGuards = ports.leases === undefined ? [] : [conversationLeaseGuard(ports.leases)];
    this.core = {
      registry,
      tokens,
      ports,
      serial: this.serial,
      requireMayTouch: (caller, target) => this.requireMayTouch(caller, target),
      requireTokens: () => this.requireTokens(),
      write: async (record, previous, change) => await this.write(record, previous, change),
      saveDetails: async (ferret, details) => await this.saveDetails(ferret, details),
    };
  }

  /**
   * Whether the owner cut `ferret` off: the token directory says so, OR the session document's mark does (so a cut-off
   * written by only one of the two, or by the lifecycle's own revoke, is never read as "not cut off"). A document that
   * cannot be read throws, so the launch refuses rather than guessing.
   */
  private async isCutOff(ferret: FerretId): Promise<boolean> {
    return this.tokens.isCutOff(ferret) || (await this.ports.cutOffMark?.isCutOff(ferret)) === true;
  }

  async get(ferret: FerretId): Promise<FerretSummary | undefined> {
    const summary = this.registry.summary(ferret) ?? (await this.ports.archived?.(ferret));
    return summary === undefined ? undefined : this.mark(summary, await this.marks());
  }

  launchFacts(ferret: FerretId) {
    return readLaunchFacts(this.core, ferret);
  }

  /** The ferret an id or a callsign addresses (the protocol's one rule: `resolveAgentAddress`). */
  async resolve(reference: string): Promise<FerretAddress> {
    await this.ports.ready?.();
    const resolution = resolveAgentAddress(
      reference,
      this.registry.list().map(ferret => ({ id: ferret.id, name: ferret.name, status: ferret.state })),
    );
    if (resolution.kind === 'session') return { kind: 'ferret', id: resolution.id as FerretId };
    if (resolution.kind === 'ambiguous')
      return { kind: 'ambiguous', message: ambiguousAgentAddressMessage(resolution.name, resolution.candidates) };
    return this.ports.archivedAddress?.(reference) ?? { kind: 'unknown' };
  }

  /**
   * Whether the roster {@link list} answers is the whole truth: the records finished loading AND every one the state lists was
   * read. It NEVER waits: `false` while the load has not settled (a synchronous flag, `FerretsPorts.wholeRoster`), after a load
   * that failed, or with a record left out. `list` itself is unchanged.
   */
  async rosterComplete(): Promise<boolean> {
    return this.ports.wholeRoster?.() ?? true;
  }

  /** See `FerretsApi.launchDrift`: the harness's own comparison, bounded by the same deadline as the other harness reads. */
  async launchDrift(ferret: FerretId): Promise<'current' | 'mode' | 'other' | 'unknown'> {
    const record = await this.get(ferret);
    const ask = record === undefined ? undefined : this.ports.harness(record.harness)?.launchSettings;
    const harness = record === undefined ? undefined : this.ports.harness(record.harness);
    if (ask === undefined || harness === undefined) return 'unknown';
    const said = await this.withinDeadline(
      (async () => await ask.call(harness, ferret))().catch(() => undefined),
      undefined,
      RUNNER_UNAVAILABLE_DEADLINE_MS,
    );
    if (said?.kind === 'current') return 'current';
    if (said?.kind !== 'drifted') return 'unknown';
    return said.sections.includes('permission-mode') ? 'mode' : 'other';
  }

  /** The start line this service waits starts in (`StartLine`); bound once at registration. */
  bindStartLine(line: StartLine): void {
    this.line = line;
  }

  /**
   * A waiting start whose turn has come: out of the line, then through the ordinary start path. A start decided in this process
   * keeps its decision; a restored start is asked again for current launch facts. `undefined`: it was not waiting any more
   * (stopped first). A start that cannot go on settles the ferret `stopped` (`start_failed`) like a detached one.
   * The caller says when: this never reads the machine.
   */
  async releaseQueued(
    id: FerretId,
  ): Promise<
    | { readonly left: NonNullable<ReturnType<StartLine['leave']>>; readonly result: Result<FerretId, StartFailure> }
    | undefined
  > {
    const line = this.line;
    if (line === undefined) return undefined;
    const queued = await line.queued(id);
    const left = line.release(id);
    if (left === undefined) return undefined;
    try {
      let result: Result<FerretId, StartFailure>;
      try {
        result =
          queued === undefined
            ? failed('failed', 'its waiting request could not be read, so it did not start')
            : await this.startNamed(
                id,
                queued.name,
                requestOf(queued, this.registry.get(id)),
                queued.origin,
                {
                  ferret: id,
                  released: queued.notice === undefined ? {} : { notice: queued.notice },
                  ...(queued.notInWardenTree === true ? { notInWardenTree: true as const } : {}),
                },
                // Only while deciding: Packs sees that this candidate already occupies a place in its lead's width.
                input => line.deciding(id, left, () => this.ports.decide(input)),
              );
      } catch {
        result = failed('failed', DETACHED_LAUNCH_FAILED);
      }
      // A start that did not go on leaves a `starting` record with no pane: settle it as a detached start's failure is.
      if (!result.ok) {
        // Its words stand only in the waiting request, which goes below: a start refused before its own first write keeps them here.
        if (queued !== undefined)
          await this.serial.run(
            id,
            async () => await this.keepWaitingWords(id, requestOf(queued), queued.notInWardenTree),
          );
        await this.finishDetached(id, Promise.resolve(result));
      }
      return { left, result };
    } finally {
      this.queuedDecisions.delete(id);
      await line.finish(id);
    }
  }

  /**
   * The words of a start that waited and will not run now: written where a start writes them (the assigned task, its files, the stamp), so
   * a Resume still sends them, once. Only for a ferret that is still waiting to begin: one its launch reached has them there already, and
   * one somebody stopped was given up. Files that cannot be taken any more leave the words, which then say so. It never changes how the start ends.
   */
  private async keepWaitingWords(id: FerretId, request: StartRequest, notInWardenTree?: true): Promise<void> {
    const record = this.registry.get(id);
    if (record?.state !== 'starting' || record.handle !== undefined) return;
    // Only a request with files can be refused here.
    const alone = { prompt: `${request.prompt ?? ''}\n\n${FILES_NOT_KEPT}`, files: [] };
    const { prompt, files } = await this.openingFor(id, request.prompt, request.options?.initialAttachments).then(
      opening => (opening.ok ? opening.value : alone),
      () => alone,
    );
    // The start has failed already: words that cannot be written change nothing about that, and its page then promises nothing.
    await this.sessionStep(record, 'start', prompt, undefined, files, notInWardenTree).catch(() => undefined);
  }

  bindRemote(bind: (seat: MachineSeat) => BoundRemote): void {
    const { serial, ports } = this;
    const [write, settle] = [this.write.bind(this), this.settle.bind(this)];
    this.remote = bind({
      serial,
      ports,
      write,
      settle,
      claim: this.takeName.bind(this),
      keep: this.saveDetails.bind(this),
    });
  }

  async list(filter?: FerretFilter): Promise<readonly FerretSummary[]> {
    const marks = await this.marks();
    return this.registry.list(filter).map(summary => this.mark(summary, marks));
  }

  /**
   * The folder a ferret was started in, as its REAL path (today's `secrets/sign-in-context.ts` `folderOf`). The
   * recorded folder is already a real path (resolved when the ferret was started), so it must still BE its own real
   * path now: a folder since swapped for a symlink to another folder resolves elsewhere and answers nothing, as does
   * a failed resolve or an unknown ferret.
   */
  async workFolder(ferret: FerretId): Promise<{ readonly folder: string } | undefined> {
    await this.ports.ready?.();
    const record = this.registry.get(ferret);
    if (record?.folder === undefined || this.ports.realPath === undefined) return undefined;
    const folder = await this.ports.realPath(ferret, record.folder).catch(() => undefined);
    return folder === undefined || folder !== record.folder ? undefined : { folder };
  }

  /** The branch the ferret's work folder is on now (`.git/HEAD` as text inside its own `work` root); `undefined` when it has no placeable folder. */
  async workBranch(ferret: FerretId): Promise<FerretWorkBranch | undefined> {
    const work = await this.workFolder(ferret);
    const read = this.ports.readWorkText;
    if (work === undefined || read === undefined) return undefined;
    return await workBranchOf(work.folder, path => read(ferret, path, MAX_GIT_TEXT));
  }

  /**
   * Today's `pack.result` read of `summary.md` (fyd.ts): a ferret this daemon does not know has none, and neither has
   * one that has not finished — a revived ferret's previous `summary.md` is not its report while it works on.
   */
  async summary(ferret: FerretId): Promise<string | undefined> {
    return await this.finishedSummary(ferret).catch(() => undefined);
  }

  /**
   * `summary`, except that a `summary.md` that is there and cannot be read REJECTS instead of reading as none: a reader
   * that tells a person "it reported nothing" must not say so about a file it could not open.
   */
  async finishedSummary(ferret: FerretId): Promise<string | undefined> {
    await this.ports.ready?.();
    // An archived ferret left memory but is stopped by definition: its record on disk says so, and a read brings nothing back.
    const state = this.registry.get(ferret)?.state ?? (await this.ports.archived?.(ferret))?.state;
    if (state !== 'stopped' || this.ports.summaryText === undefined) return undefined;
    return await this.ports.summaryText(ferret);
  }

  /** A project's folder moved: the managed worktree records under it follow (the contract's `relocateWorktrees()`). */
  async relocateWorktrees(from: string, to: string): Promise<void> {
    await this.ports.relocateWorktrees?.(from, to);
  }

  /** The managed worktree registry, durable facts only (the contract's `managedWorktrees()`). */
  async managedWorktrees(): Promise<readonly ManagedWorktreeSummary[]> {
    return (await this.ports.managedWorktrees?.()) ?? [];
  }

  /**
   * Port-only (not a {@link FerretsApi} member): whether a start under `parent` would be stamped into the Warden's
   * lineage, as the session documents say. `false` with the session port unbound (nothing is stamped then). Rejects when
   * the documents cannot be read, and when a bound session port (which stamps) has no way to answer: a stamp written
   * with the lineage check silently off would be the unsafe reading, so the question fails closed.
   */
  async inWardenLineage(parent: FerretId): Promise<boolean> {
    const session = this.ports.session;
    if (session === undefined) return false;
    if (session.inWardenLineage === undefined)
      throw new Error('the session port stamps but cannot say whether a parent is in the Warden’s tree');
    return await session.inWardenLineage(parent);
  }

  mayTouch(caller: FerretId, target: FerretId): boolean {
    return this.registry.mayTouch(caller, target);
  }

  children(ferret: FerretId): readonly FerretId[] {
    return this.registry.children(ferret);
  }

  harnesses(): readonly HarnessKey[] {
    return this.ports.harnessKeys();
  }
  harnessFacts = (key: HarnessKey): Harness['facts'] | undefined => harnessFacts(this.ports.harness(key));
  harnessRuntime = (key: HarnessKey): Harness['runtime'] => this.ports.harness(key)?.runtime;
  /** The harness's own copy of one conversation of the owner's history, in its shared pool (`Harness.importConversation`). */
  async importConversation(
    key: HarnessKey,
    input: ConversationImport,
  ): Promise<Result<void, { readonly reason: string }>> {
    const harness = this.ports.harness(key);
    if (harness === undefined)
      return err({ reason: `The ${key} harness is off, so its conversation cannot be copied.` });
    if (harness.importConversation === undefined)
      return err({ reason: `The ${key} harness keeps no shared copy of a conversation.` });
    try {
      return await harness.importConversation(input);
    } catch {
      return err({ reason: 'The conversation could not be copied.' });
    }
  }

  /** What each harness that answered holds of past conversations (maybe none: its switch is off); one that fails is left out. */
  async historySources(): Promise<
    readonly { readonly harness: HarnessKey; readonly sources: readonly HarnessHistorySource[] }[]
  > {
    const found: { readonly harness: HarnessKey; readonly sources: readonly HarnessHistorySource[] }[] = [];
    for (const key of this.ports.harnessKeys()) {
      const harness = this.ports.harness(key);
      if (harness?.historySources === undefined) continue;
      // A harness that answered with nothing is listed (the index then forgets what it read from it); one that threw is not.
      const sources = await harness.historySources().catch(() => undefined);
      if (sources !== undefined) found.push({ harness: key, sources });
    }
    return found;
  }

  /** Logins' ledger of ended logins and the marks it makes (`FerretsApi.markLoginEnded / Restored`, the `login-ended` hint): `login-ended.ts`. */
  readonly loginEnded: LoginEnded = createLoginEnded({
    liveFerrets: async () => {
      await this.ports.ready?.();
      return this.registry
        .list()
        .filter(ferret => ferret.state !== 'stopped')
        .map(ferret => ({ id: ferret.id, login: this.registry.get(ferret.id)?.login }));
    },
    write: async (ferret, mark) => (await this.ports.session?.markLogin?.(ferret as FerretId, mark)) ?? false,
    loginOf: ferret => this.registry.get(ferret as FerretId)?.login,
    hint: login => this.ports.loginHint?.(login),
  });

  /**
   * The Warden's stalled mark (`FerretsApi.markStalled`), on a ferret that is running only: a stopped or unknown one is a
   * no-op. Answers whether the state document changed; a Ferrets with no session files marks nothing.
   */
  async markStalled(ferret: FerretId, stalled: boolean): Promise<boolean> {
    await this.ports.ready?.();
    const record = this.registry.get(ferret);
    if (record === undefined || record.state === 'stopped') return false;
    return (await this.ports.session?.markStalled?.(ferret, stalled)) ?? false;
  }

  /**
   * `FerretsApi.exclusive`: `work` on the ferret's one mutation queue (the same one a start, stop and resume run on), after the
   * service is ready. Not re-entrant.
   */
  async exclusive<T>(ferret: FerretId, work: () => Promise<T>): Promise<T> {
    await this.ports.ready?.();
    return await this.serial.run(ferret, work);
  }

  /**
   * A running ferret's harness went on in another conversation (`followed-conversation.ts`), on this ferret's queue
   * (`exclusive`): only `harnessConversation`, the transcript naming the old one and the spend marks change (`followed-record.ts`). `false`: it holds another one.
   */
  async recordFollowedConversation(
    ferret: FerretId,
    from: string,
    to: string,
    change: FollowedRecordChange,
  ): Promise<boolean> {
    const record = this.registry.get(ferret);
    if (record?.harnessConversation !== from) return false;
    await this.write(withFollowedConversation(record, from, to, change), record.state, 'state');
    return true;
  }

  /** The handle `ferret.json` keeps while the ferret runs; a stop clears it. */
  async handle(ferret: FerretId): Promise<RunnerHandle | undefined> {
    await this.ports.ready?.();
    return this.registry.get(ferret)?.handle as RunnerHandle | undefined;
  }

  async start(
    request: StartRequest,
    origin: LaunchOrigin,
    admission: StartAdmission = {},
  ): Promise<Result<FerretId, StartFailure>> {
    // `by` is closed by the port's type only, and a plugin's cast is not checked by it. A start that reached
    // `start.decide` as `by: 'resume'` would be answered without Packs' limits, so any other `by` is refused here.
    if (!Object.hasOwn(START_ASKERS, request.by)) return failed('refused', START_ASKER_REFUSAL);
    // `queue` and `released` are this service's own words: a caller's are dropped, so no plugin can skip `start.decide` with them.
    const { queue: _queue, released: _released, ...asked } = admission;
    admission = asked;
    if (request.machine !== undefined) return await startOnMachine(this.remote, request, origin, admission);
    if (!FerretRecordSchema.shape.harnessConversation.safeParse(request.harnessConversation).success)
      return failed('refused', 'the harness conversation id must contain between 1 and 256 characters');
    if (request.parent !== undefined && this.registry.get(request.parent) === undefined)
      return failed('refused', `no ferret ${request.parent} to be the lead of this one`);
    const replay = admission.ferret !== undefined && this.registry.get(admission.ferret) !== undefined;
    const busy = machineStartRefusal(origin, replay, this.ports.machineHold);
    // A helper an agent asked for waits in the line instead of being refused; everything else keeps today's refusal.
    // While anyone is already waiting the new start waits behind them even with room (first come, first served).
    const waitsFor = queueableFor(request, origin, admission, replay, this.line, this.ports.machineHold);
    if (busy !== undefined && waitsFor === undefined) return err(busy);
    // Secure browsing is decided HERE, for every caller of `FerretsApi.start`: a helper inherits it from its parent and a project's
    // default applies, whatever the request carries; the effective value is what the record persists.
    try {
      request = await withEffectiveSecureBrowser(request, origin, {
        secureFerret: ferret => this.registry.detailsOf(ferret)?.options?.secureBrowser === true,
        projectDefault: async folder => (await this.ports.projectSecureBrowser?.(folder)) ?? false,
      });
    } catch (error) {
      return failed(
        'refused',
        `secure browsing could not be decided for this start (${error instanceof Error ? error.message : String(error)}), so nothing was started`,
      );
    }
    const id = admission.ferret ?? this.ports.newId();
    const named = await this.takeName(id, request);
    if (!named.ok) return named;
    const giveBack = async () => {
      // A start that never wrote its record gives the reservation back; a written one keeps it, as today.
      if (this.registry.get(id) === undefined) await this.ports.claims?.release(named.value, id).catch(() => undefined);
    };
    try {
      const result = await this.startNamed(
        id,
        named.value,
        request,
        origin,
        waitsFor === undefined ? admission : { ...admission, queue: waitsFor },
      );
      if (!result.ok) await giveBack();
      return result;
    } catch (error) {
      await giveBack();
      throw error;
    }
  }

  /** A system callsign (`learning-000001`) for a helper the daemon starts itself, issued by the bound issuer. */
  async systemCallsign(prefix: SystemCallsignPrefix): Promise<string> {
    await this.ports.ready?.();
    if (this.ports.systemCallsign === undefined) throw new Error('system callsigns are not bound');
    return await this.ports.systemCallsign(prefix);
  }

  private nowMs(): number {
    // The kernel clock answers a valid ISO instant, so the parse is total.
    return Date.parse(this.ports.now());
  }

  /**
   * The callsign a start answers to, taken through the claim ledger BEFORE the record exists (today's
   * `claimStartName`). The registry stays the one owner of "a running ferret holds this name"; the ledger adds the
   * reservations of starts in flight and the window a stopped ferret's name is kept. A REQUESTED name is refused when
   * taken, unless the caller allowed the fallback (a free pool name instead). An AUTOMATIC one never costs the start:
   * when the ledger cannot reserve one (spent pool, unreadable ledger, failed draw) the ferret answers to its own id,
   * as today's unnamed session did; a pool name there would be unreserved and two starts could pick the same one.
   */
  private async takeName(id: FerretId, request: StartRequest): Promise<Result<string, StartFailure>> {
    const requested = request.name?.trim();
    if (requested) {
      const fallback = request.options?.teammateFallback === true;
      // The ledger already holds running names through `nameClaims`; with the fallback on it decides, not this sentence.
      const holder = fallback ? undefined : this.registry.nameHolder(requested);
      if (holder !== undefined && holder !== id)
        return failed('refused', `the name ${requested} is held by running ferret ${holder}`);
      if (this.ports.claims === undefined) return ok(requested);
      const claim = await claimStartName(
        this.ports.claims,
        id,
        { teammate: requested, ...(fallback ? { teammateFallback: true } : {}) },
        this.nowMs(),
      );
      if (claim.ok) return ok(claim.callsign ?? requested);
      return failed('refused', claim.error.message);
    }
    if (this.ports.claims !== undefined) {
      const claim = await claimStartName(this.ports.claims, id, {}, this.nowMs());
      if (claim.ok && claim.callsign !== undefined) return ok(claim.callsign);
    }
    // The ledger could not reserve: the ferret answers to its id (the unnamed shape `takeName` documents).
    if (this.ports.claims !== undefined) return ok(id);
    const name = this.ports.newName(candidate => this.registry.nameHolder(candidate) !== undefined);
    const holder = this.registry.nameHolder(name);
    if (holder !== undefined) return failed('refused', `the name ${name} is held by running ferret ${holder}`);
    return ok(name);
  }

  /**
   * The opening message a start hands its ferret (today's `composeOpeningMessage`): the prompt itself, or, when the start
   * carried files (`start -f`), the prompt followed by the section the attachment owner words, with the files to write
   * first. Planned BEFORE the first write of a start, so a refusal (no owner for attachments, nothing to attach them to,
   * too many files, a file too large, an unsafe name) leaves nothing behind and gives the callsign back. Attachments
   * with no opening message are refused rather than invented into one: there would be no document for them to live in.
   */
  private async openingFor(
    id: FerretId,
    prompt: string | undefined,
    attachments: StartOptions['initialAttachments'],
  ): Promise<Result<{ readonly prompt: string | undefined; readonly files: readonly OpeningFile[] }, StartFailure>> {
    if (attachments === undefined || attachments.length === 0) return ok({ prompt, files: [] });
    if (prompt === undefined || prompt.trim() === '')
      return failed(
        'refused',
        'attachments belong to an opening message: start with a prompt, or start bare without files',
      );
    const source = this.ports.openingAttachments?.();
    const session = this.ports.session;
    if (source === undefined || session?.attachmentsFolder === undefined || session.attach === undefined)
      return failed('refused', 'this daemon cannot take attachments with a start: the plugin that owns them is off');
    let directory: string;
    try {
      directory = await session.attachmentsFolder(id);
    } catch {
      return failed('failed', "this ferret's attachments folder could not be named, so it was not started");
    }
    const planned = source.plan({ attachments, directory });
    if (!planned.ok) return failed('refused', planned.error);
    const files: OpeningFile[] = [];
    for (const planFile of planned.value.files) {
      // Every planned file lies DIRECTLY in the folder named: a name that climbs out of it, or into a sub-folder, is refused.
      const name = posix.relative(directory, planFile.file);
      if (name === '' || name === '..' || posix.isAbsolute(name) || name.includes('/'))
        return failed('refused', "an attachment would be written outside the ferret's attachments folder");
      files.push({ name, contents: planFile.contents });
    }
    return ok({ prompt: `${prompt}\n${planned.value.section}`, files });
  }

  /** An agent may start nothing in the state home; a fence that cannot be built refuses too (never a lexical guess). */
  private async stateHomeRefusal(folder: string): Promise<Result<never, StartFailure> | undefined> {
    if (this.ports.stateHomeHolding === undefined) return failed('state_home_unresolved', STATE_HOME_UNRESOLVED);
    try {
      const home = await this.ports.stateHomeHolding(folder);
      return home === undefined ? undefined : failed('state_home', stateHomeSentence(home));
    } catch {
      return failed('state_home_unresolved', STATE_HOME_UNRESOLVED);
    }
  }

  private async startNamed(
    id: FerretId,
    name: string,
    request: StartRequest,
    origin: LaunchOrigin,
    admission: StartAdmission,
    decide?: FerretsPorts['decide'],
  ): Promise<Result<FerretId, StartFailure>> {
    // A canonical work folder goes through the same check as the anchor.
    const anchor = this.ports.folder(request.folder);
    if (!anchor.ok) return failed('folder', anchor.error);
    if (request.workFolder !== undefined && !canonicalFolder(request.workFolder))
      return failed('folder', 'the work folder must be an absolute path with no . or .. segment');
    const folder = request.workFolder === undefined ? anchor : this.ports.folder(request.workFolder);
    if (!folder.ok) return failed('folder', folder.error);
    if (request.by === 'ferret') {
      const fenced = await this.stateHomeRefusal(folder.value);
      if (fenced !== undefined) return fenced;
    }
    // A start naming a runtime launches with THAT runtime's harness and login (Runtimes answers), resolved before any write:
    // a runtime that cannot serve refuses here, never launched signed out. A start naming no runtime, login or harness is on
    // the machine's DEFAULT runtime (v4 parity) and its login gate; with none, `defaultHarnessKey` picks the harness.
    const picks = await this.chooseFor(request);
    if (!picks.ok) return picks;
    // Nothing is written or launched in this loop, so trying the NEXT named model after a refusal about the runtime (no
    // quota, a login that needs signing in, a model not offered) can never start two ferrets. A refusal that is about the
    // caller, the project or the run is decided later and ends the start at once with its own sentence.
    const skipped: string[] = [];
    let chosenWhy: string | undefined;
    let resolved: Result<RuntimeAccount | undefined, StartFailure> | undefined;
    let asked: string | undefined;
    for (const [index, pick] of picks.value.entries()) {
      // One fresh value per try: it says whether Runtimes' own check ended THIS try, never an earlier one.
      const ended = { value: false };
      let unoffered = false;
      request = pick.request;
      const fallback = await this.defaultRuntimeFor(request);
      if (!fallback.ok) return fallback;
      asked = request.runtime ?? fallback.value;
      const tried = await this.resolveRuntime(
        asked,
        {
          harness: request.harness,
          login: request.login,
          ...(admission.released === undefined ? {} : { relaunch: true as const }),
          ended,
        },
        undefined,
        launchMode(request.options?.mode),
      );
      let refusal: StartFailure | undefined = tried.ok ? undefined : tried.error;
      if (tried.ok) {
        const unserved = await this.ports.modelRefusal?.(tried.value?.runtime ?? asked, request.options?.model);
        if (unserved !== undefined) {
          refusal = { code: 'unservable_model', reason: unserved };
          unoffered = true;
        }
      }
      if (refusal === undefined) {
        resolved = tried;
        chosenWhy = skipped.length === 0 ? pick.why : `${pick.why ?? ''} Skipped: ${skipped.join('; ')}.`.trim();
        break;
      }
      if (picks.value.length === 1 || (ended.value && !unoffered)) return err(refusal);
      skipped.push(`${request.options?.model ?? asked} on ${asked}: ${refusal.reason}`);
      if (index === picks.value.length - 1)
        return failed(
          'refused',
          `fy new --auto tried every model the routing prompt names and none could start, so nothing was started: ${skipped.join('; ')}. Run \`fy recommend\` to see every model with its start command, or name a runtime with --runtime <name>.`,
        );
    }
    // Only reachable with no candidate at all (a chooser that answered nothing): the same plain refusal as no chooser.
    if (resolved === undefined || !resolved.ok) return failed('refused', AUTO_NO_CHOOSER);
    const runtimeName = resolved.value?.runtime ?? asked;
    request = withRuntimeModel(request, resolved.value?.model);
    const login = resolved.value?.login ?? request.login;
    const harnessKey = resolved.value?.harness ?? request.harness ?? defaultHarnessKey(this.ports.harnessKeys());
    if (harnessKey === undefined) return failed('harness_unavailable', 'no harness plugin is on');
    if (this.ports.harness(harnessKey) === undefined)
      return failed('harness_not_installed', `no harness ${harnessKey} is installed on this machine`);
    const unfit = relocatedRefusal(request, this.ports.harness(harnessKey), harnessKey, origin);
    if (unfit !== undefined) return unfit;
    // The runner this ferret will be stamped with, chosen once here and used for the record below. A runner that says it cannot
    // start a ferret now (no tmux on this computer) refuses BEFORE the decide and the first write: no record, no name kept.
    const chosenRunner = await chooseRunner(this.ports.harness(harnessKey), runtimeName);
    const cannotRun = await this.runnerCannot(this.ports.runnerFor?.(chosenRunner.runner));
    if (cannotRun !== undefined) return failed('runner_unavailable', cannotRun);
    // Bind before admission; the launch verifies this identity again before the harness starts.
    const bound = await this.bindLaunchFolder(folder.value, origin, birthOf(origin));
    if (!bound.ok) return bound;
    return await this.worktreeFolders.launch(
      bound.value?.realPath ?? folder.value,
      () => failed('refused', 'a worktree move is in progress in this folder'),
      async () => {
        // A parent always makes this a helper, including when the request says lead.
        const role = request.parent !== undefined ? 'helper' : (request.role ?? 'lead');
        const launchIdentity = { harness: harnessKey, runtime: runtimeName, login };
        const queuedDecision = admission.released === undefined ? undefined : this.queuedDecisions.get(id);
        if (queuedDecision !== undefined && !sameLaunchIdentity(queuedDecision, launchIdentity))
          return failed('refused', QUEUED_IDENTITY_CHANGED);
        // Only a start decided by THIS process may reuse that decision (and the takers' in-memory launch facts).
        // A restored start goes through the same decision path, including its refusal sentence, before it launches.
        const decided =
          queuedDecision !== undefined
            ? { decision: { allow: true } as HookDecision, request, notice: admission.released?.notice }
            : await decideStart(
                decide ?? this.ports.decide.bind(this.ports),
                {
                  ferret: id,
                  name,
                  role,
                  ...(request.parent === undefined ? {} : { parent: request.parent }),
                  ...(request.pack === undefined ? {} : { pack: request.pack }),
                  harness: harnessKey,
                  ...(runtimeName === undefined ? {} : { runtime: runtimeName }),
                  ...(login === undefined ? {} : { login }),
                  folder: folder.value,
                  ...(bound.value?.realPath === undefined ? {} : { realFolder: bound.value.realPath }),
                  by: request.by,
                  ...(request.options?.model === undefined ? {} : { model: request.options.model }),
                  ...(request.options?.fast === undefined ? {} : { fast: request.options.fast }),
                  // A start's own compaction trigger is judged by the taker that knows the model's window; a relaunch asks none.
                  ...(request.options?.compactAt === undefined ? {} : { compactAt: request.options.compactAt }),
                  ...(request.options?.allowScratch === undefined
                    ? {}
                    : { allowScratch: request.options.allowScratch }),
                },
                request,
              );
        if (!decided.decision.allow) return refusedBy(decided.decision);
        const notice =
          [chosenWhy, decided.notice ?? admission.released?.notice]
            .filter((line): line is string => line !== undefined)
            .join('\n') || undefined;
        request = decided.request;
        // A start that names a past conversation REQUIRES its transcript: staged before the first write, or refused here.
        const named = admission.conversationInPool === true ? undefined : request.harnessConversation;
        const staged = await stageConversation(
          this.ports.conversationStage?.(),
          harnessKey,
          named,
          request.conversationSource,
          request.by === 'owner' && origin.kind === 'person',
        );
        if (!staged.ok) return staged;
        try {
          // The harness's own refusal of that conversation on this login, asked BEFORE the first write: nothing is recorded, and
          // the copy just staged goes away again, so the next try looks at the owner's file anew.
          if (named !== undefined && staged.value !== undefined) {
            const asked = this.ports.now();
            const unresumable = await this.resumeRefusalOn({
              format: 1,
              id,
              name,
              role,
              harness: harnessKey,
              runner: chosenRunner.runner,
              ...(runtimeName === undefined ? {} : { runtime: runtimeName }),
              ...(login === undefined ? {} : { login }),
              folder: folder.value,
              state: 'starting',
              harnessConversation: named,
              createdAt: asked,
              stateAt: asked,
            });
            // A question that could not be answered decides nothing here: the launch makes the same judgment again and refuses itself.
            if (unresumable !== undefined && unresumable !== RESUME_UNJUDGED) {
              await this.ports
                .harness(harnessKey)
                ?.takeBackImport?.(named)
                .catch(() => undefined);
              return failed('refused', `${unresumable}. The ferret was not started, so nothing was resumed.`);
            }
          }
          // The opening message with its attachments planned, still before the first write: a refusal leaves nothing behind.
          const opening = await this.openingFor(id, request.prompt, request.options?.initialAttachments);
          if (!opening.ok) return opening;
          if (request.options !== undefined) {
            // The opening attachments are this start's request alone: their bytes are never written into `details.json`.
            const { title, initialAttachments: _attached, allowScratch: _scratch, ...options } = request.options;
            await this.saveDetails(id, {
              ...(notice === undefined ? {} : { notice }),
              ...(Object.keys(options).length === 0 ? {} : { options }),
              ...(title === undefined ? {} : { title, titleSource: 'owner' as const }),
            });
          }
          const runner = chosenRunner;
          const at = this.ports.now();
          const record: FerretRecord = {
            format: 1,
            id,
            name,
            ...(request.parent === undefined ? {} : { parent: request.parent }),
            ...(request.pack === undefined ? {} : { pack: request.pack }),
            role,
            harness: harnessKey,
            mode: launchMode(request.options?.mode),
            birth: birthOf(origin),
            runner: runner.runner,
            ...(runtimeName === undefined ? {} : { runtime: runtimeName }),
            ...(login === undefined ? {} : { login }),
            folder: folder.value,
            state: 'starting',
            ...(request.harnessConversation === undefined ? {} : { harnessConversation: request.harnessConversation }),
            ...(admission.conversationInPool !== true ||
            request.harnessConversation === undefined ||
            admission.spendFromOffset === undefined
              ? {}
              : { spendFrom: { conversation: request.harnessConversation, offset: admission.spendFromOffset } }),
            createdAt: at,
            stateAt: at,
          };
          // `--detach` answers when the ferret is recorded, not when it has launched: `recorded` settles at that point.
          let recordedOk: () => void = () => undefined;
          let recordedFailed: (error: unknown) => void = () => undefined;
          const recorded = new Promise<void>((resolve, reject) => {
            recordedOk = resolve;
            recordedFailed = reject;
          });
          recorded.catch(() => undefined); // read below only when detached; otherwise the start's own result carries the failure
          const launchHere = async (running: FerretRecord) =>
            await this.launch(running, opening.value.prompt, running.harnessConversation, 'start', undefined, {
              attached: opening.value.files,
              bound: bound.value,
              ...(request.relocated === undefined ? {} : { relocated: request.relocated }),
              ...(admission.notInWardenTree === true ? { notInWardenTree: true as const } : {}),
            });
          const launched = this.serial.run(id, async () => {
            if (admission.released !== undefined) {
              // Its turn came: the record and its cause were written when it queued. A stop that came first settled it, and that stands.
              const waiting = this.registry.get(id);
              if (waiting === undefined || waiting.state !== 'starting' || waiting.handle !== undefined)
                return failed('refused', 'it was stopped while it waited, so it did not start');
              // Repointing uses this same lane: the record cannot change identity between this check and the launch.
              if (!sameLaunchIdentity(waiting, launchIdentity)) return failed('refused', QUEUED_IDENTITY_CHANGED);
              recordedOk();
              // Its start begins NOW: a helper that waited past the slow-start limit is not a slow start the moment it leaves the line.
              const beginning = { ...waiting, stateAt: this.ports.now() };
              await this.write(beginning, waiting.state, 'started');
              return await launchHere(beginning);
            }
            try {
              // The cause is on disk before the ferret's record: a start with no cause is an unwanted one.
              const no = await this.ports.causes?.begin(id, 'start', startActorOf(request), `started by ${request.by}`);
              if (no !== undefined) throw new Error(no);
              await this.write(record, undefined, 'started');
              await noteRunnerFallback(runner, (type, data) => this.ports.history?.(id, type, data));
              this.ports.started?.({
                ferret: id,
                name,
                role,
                ...(request.parent === undefined ? {} : { parent: request.parent }),
                ...(request.pack === undefined ? {} : { pack: request.pack }),
                folder: folder.value,
                by: request.by,
                ...(request.prompt === undefined || request.prompt === '' ? {} : { brief: request.prompt }),
                ...(request.options?.label === undefined ? {} : { label: request.options.label }),
                ...(request.options?.card === undefined ? {} : { card: request.options.card }),
              });
            } catch (error) {
              recordedFailed(error);
              throw error;
            }
            recordedOk();
            if (admission.queue !== undefined && this.line !== undefined)
              return await this.holdInLine(this.line, admission.queue, record, request, origin, admission, notice);
            return await launchHere(record);
          });
          if (request.detach !== true) return await launched;
          // Observe before awaiting recorded: a rejected write must not leave an unhandled launch rejection.
          // finishDetached settles and reports failures and rejections after acknowledgement.
          launched.catch(() => undefined);
          await recorded;
          void this.finishDetached(id, launched);
          return ok(id);
        } finally {
          staged.value?.release();
        }
      },
    );
  }

  /**
   * The start waits: its request goes to disk and into the line, and the ferret stays recorded `starting` with no pane, showing
   * the line's words. The answer is the same `ok(id)` a started ferret gives (`fy new` reads the words off its summary). A line that
   * cannot take it settles the ferret failed rather than leaving a ferret nothing will ever start.
   */
  private async holdInLine(
    line: StartLine,
    waitingFor: NonNullable<StartAdmission['queue']>,
    record: FerretRecord,
    request: StartRequest,
    origin: LaunchOrigin,
    admission: StartAdmission,
    notice: string | undefined,
  ): Promise<Result<FerretId, StartFailure>> {
    // Publish the remembered decision before the entry: a tick may release it while the queued journal write awaits IO.
    this.queuedDecisions.set(record.id, { harness: record.harness, runtime: record.runtime, login: record.login });
    try {
      await line.hold(
        record.id,
        queuedOf(record.name, request, origin, admission, waitingFor, this.ports.now(), notice),
      );
      await this.ports.history?.(record.id, 'start.queued', { waitingFor });
      return ok(record.id);
    } catch {
      this.queuedDecisions.delete(record.id);
      await line.finish(record.id);
      await this.keepWaitingWords(record.id, request, admission.notInWardenTree);
      await this.settle(record, 'stopped', 'stopped', { kind: 'start_failed', explained: QUEUE_UNAVAILABLE }).catch(
        () => undefined,
      );
      return failed('failed', QUEUE_UNAVAILABLE);
    }
  }

  /**
   * The end of a launch whose start was acknowledged before it ran (`fy start --detach`). A launch that succeeded needs
   * nothing. A failure, whether it came back as a failed Result or as a thrown error, is never swallowed:
   *  - a ferret the launch already settled `stopped` (`start_failed`) needs only the diagnostic;
   *  - one left `starting` WITHOUT a handle (the stopped-record write itself failed) is settled `stopped` now, on its own
   *    lane, once more;
   *  - one left `starting` WITH a handle keeps it: a pane that could not be stopped is still alive and stays reachable by
   *    `stop`, and it is never marked stopped falsely.
   * Whatever happened, `start.failed` is written to the ferret's history with a closed code and a fixed sentence. A port's
   * own error text is never quoted (it can sit beside a credential).
   */
  private async finishDetached(id: FerretId, launched: Promise<Result<FerretId, StartFailure>>): Promise<void> {
    let failure: { readonly code: StartFailure['code']; readonly reason: string } | undefined;
    try {
      const result = await launched;
      if (!result.ok) failure = result.error;
    } catch {
      failure = { code: 'failed', reason: DETACHED_LAUNCH_FAILED };
    }
    if (failure === undefined) return;
    // Nobody was waiting for the answer, so the record is the one place where the reason can still be read.
    const refused = failure;
    let settled: boolean;
    try {
      settled = await this.serial.run(id, async () => {
        const current = this.registry.get(id);
        if (current === undefined || current.state !== 'starting') return current?.state === 'stopped';
        if (current.handle !== undefined) return false;
        await this.settle(current, 'stopped', 'stopped', {
          kind: 'start_failed',
          ...startExplanation(refused, current.folder),
        });
        return true;
      });
    } catch {
      settled = false;
    }
    try {
      await this.ports.history?.(id, 'start.failed', {
        code: failure.code,
        reason: failure.reason,
        settled,
      });
    } catch {
      // The diagnostic is best effort: a journal that cannot be written must not become an unhandled rejection.
    }
  }

  /** `cause` is why it ended when that is not simply "stopped" (`signal done` says `completed`). */
  async stop(
    ferret: FerretId,
    how: 'polite' | 'now',
    reason?: string,
    cause: FerretEndCause = { kind: 'stopped' },
    by: CauseActor = DAEMON_ACTOR,
  ): Promise<void> {
    return await this.stopFirst.stop(ferret, () =>
      this.serial.run(ferret, () => this.stopHeld(ferret, how, reason, cause, by)),
    );
  }

  /**
   * A stop for a caller that ALREADY HOLDS this ferret's key on the shared queue (the lifecycle's stop does): the same
   * stop {@link stop} makes, minus acquiring the key it would otherwise wait on forever.
   */
  async stopHeld(
    ferret: FerretId,
    how: 'polite' | 'now',
    reason: string | undefined,
    cause: FerretEndCause,
    by: CauseActor = DAEMON_ACTOR,
  ): Promise<void> {
    await this.ports.ready?.();
    const record = this.registry.get(ferret);
    if (record === undefined) return;
    // A ferret still waiting in the start line leaves it first: nothing was launched, and its request is not kept.
    const line = this.line;
    const cancelled = line?.cancel(ferret);
    // A release still owns its checked identity through early lookups; its finally is the one cleanup for that marker.
    if (line?.has(ferret) !== true) this.queuedDecisions.delete(ferret);
    if (cancelled !== undefined) await line?.finish(ferret);
    // The cause is on disk BEFORE anything is stopped; a stop always happens (no cause kept: the journal says so).
    const said = reason?.trim() || DEFAULT_STOP_REASON;
    if ((await this.ports.causes?.stopped(ferret, by, said, record.state === 'stopped')) === false)
      await this.ports.history?.(ferret, 'session.cause_unrecorded', { act: 'stop' }).catch(() => undefined);
    // A failed stop fences the ferret until a stop that RAN succeeds: a pane that vanished (the watcher's proof) says
    // nothing about the processes it owned, so the cleanup runs again even for a ferret the registry already calls
    // stopped, and even when its terminal is gone. An unreadable fence counts as one.
    const fenced = record.machine === undefined && (await this.stopFenced(ferret));
    if (record.state === 'stopped' && !fenced) return await this.restateStop(record, reason, cause);
    if (record.machine !== undefined) {
      // Asked first: the neighbours hear `ferret.stopping` only once the machine agreed, so a refused stop leaves nothing undone.
      await stopOnMachine(this.remote, record, how);
      this.ports.stopping?.(ferret);
      await this.settle(record, 'stopped', 'stopped', cause);
      return await this.ports.history?.(ferret, 'session.stopped', { reason: said });
    }
    this.ports.stopping?.(ferret);
    this.stopListeners.tell(ferret, 'stop', record.handle);
    // The pane to stop through: the record's, or for a ferret a watcher already settled, the one its failed stop kept.
    const handle =
      record.handle ?? (fenced ? await this.ports.session?.fencedHandle?.(ferret).catch(() => undefined) : undefined);
    try {
      const harness = this.ports.harness(record.harness);
      const runner = this.ports.runner(ferret);
      if (handle !== undefined && (harness === undefined || runner === undefined))
        throw new ApiError(
          503,
          'the harness or runner needed to stop this ferret is unavailable',
          'plugin_unavailable',
        );
      if (handle !== undefined && harness !== undefined && runner !== undefined) {
        // Its own terminal already gone: the handle the record kept names nobody (or, after a server restart, another
        // ferret's pane), so there is nothing to read or stop.
        if (fenced || !(await this.terminalGone(ferret, runner))) {
          await this.keepLastScreen(ferret, runner, handle as RunnerHandle);
          await harness.stop(ferret, handle as RunnerHandle, runner, how);
        }
      } else if (fenced)
        // No handle to stop through: nothing can prove the old processes ended, so the fence stays.
        throw new ApiError(
          409,
          `the previous terminal shutdown for ${ferret} was not confirmed and no terminal is recorded to stop again`,
          'stop_unconfirmed',
        );
    } catch (error) {
      // The stop's own failure is what the caller hears: a fence that cannot be written (no session document yet)
      // never replaces it.
      await this.ports.session
        ?.recordStop?.(ferret, 'failed', `${said}: ${error instanceof Error ? error.message : String(error)}`, handle)
        .catch(() => undefined);
      throw error;
    }
    // Best effort: a fence that cannot be lifted (an unreadable document) stays and refuses a resume, but it never keeps
    // this stop from settling, revoking the credential and releasing the lease.
    await this.ports.session?.recordStop?.(ferret, 'confirmed', said).catch(() => undefined);
    await this.settle(record, 'stopped', 'stopped', cause);
    // Today's `session.stopped` journal event, with the reason the caller gave or the lifecycle default.
    await this.ports.history?.(ferret, 'session.stopped', { reason: reason?.trim() || DEFAULT_STOP_REASON });
    // Once stopped, the conversation its launch provably wrote is recorded (Codex), so the id is on the record before any
    // resume asks for it. Best effort: a stop never fails over it.
    const stopped = this.registry.get(ferret);
    if (stopped !== undefined) await this.withProvedConversation(stopped).catch(() => undefined);
  }

  /**
   * A stop of a ferret that is already stopped. When it ended FAILED ({@link FAILED_ENDS}: the boot pass's
   * `terminal_gone`, a crash, a launch that never ran), this stop is the caller's decision and its cause is written over
   * that one, with today's `session.stopped` event: today's stop of a `failed` session went through and left it
   * `stopped`. Otherwise the auto-resume (during its pass, or from a ledger that outlived a crash mid-pass) and the Warden
   * would still read the death as owed a revive and relaunch the ferret against the stop. Nothing is killed (there is no
   * pane) and no token is left to revoke. An end somebody already decided (`stopped`, `completed`), a clean exit and a
   * stopped record with no cause stand: nothing is written, as today's stop of a `stopped` session changed nothing.
   */
  private async restateStop(record: FerretRecord, reason: string | undefined, cause: FerretEndCause): Promise<void> {
    if (record.cause === undefined || !FAILED_ENDS.has(record.cause.kind)) return;
    await this.settle(record, 'stopped', 'stopped', cause);
    await this.ports.history?.(record.id, 'session.stopped', { reason: reason?.trim() || DEFAULT_STOP_REASON });
  }

  /**
   * Settles a ferret whose terminal the runner PROVED gone (W2-a, today's `TmuxSessionExitObserver.settle` for a `gone`
   * pane): stopped, its end cause `terminal_gone`, and today's `session.exited` journal event after the record is
   * durable. A COMPARE-AND-SET under the ferret's own queue: only while it is still live on exactly `handle`. Anything
   * that moved in between (a stop, a resume that relaunched it on another pane) wins, and false is answered. Nothing is
   * killed or launched: the pane is already gone. Its attachments are released as a stop releases them.
   *
   * `handle` is `undefined` for a live record that holds NO handle (a converted v4 ferret: a handle without proof of its
   * pane is dropped), which has no pane id to compare and could never be settled otherwise: the compare-and-set then
   * lands only while the record STILL holds none. A record that gained a handle meanwhile was relaunched, which wins.
   */
  async settleGone(
    ferret: FerretId,
    handle: string | undefined,
    exited: { readonly from: string; readonly reason: string; readonly explained?: string },
    /**
     * Asked INSIDE the ferret's queue, after the compare-and-set: whether the terminal is STILL proven gone. A pane id is
     * not an incarnation (a private tmux server hands `%0` out again), so a proof taken before the queue was reached can
     * be about a pane a relaunch has since replaced on the very same handle. Absent: the caller's own proof stands (the
     * boot pass, which runs before anything can relaunch).
     */
    stillGone?: () => Promise<boolean>,
  ) {
    return await this.serial.run(ferret, async () => {
      await this.ports.ready?.();
      const record = this.registry.get(ferret);
      // A linked ferret has no pane here to be gone: its end is that machine's to say (`MachineFerrets.look`).
      if (record?.machine !== undefined) return false;
      if (record === undefined || (record.state !== 'working' && record.state !== 'idle') || record.handle !== handle)
        return false;
      if (stillGone !== undefined && !(await stillGone().catch(() => false))) return false;
      this.ports.stopping?.(ferret);
      this.stopListeners.tell(ferret, 'ended', handle);
      await this.settle(record, 'stopped', 'stopped', { kind: 'terminal_gone', explained: exited.explained });
      await this.ports.history?.(ferret, 'session.exited', {
        reason: exited.reason,
        from: exited.from,
        status: 'failed',
        pane: 'gone',
        exitCode: null,
        signal: null,
      });
      return true;
    });
  }

  /**
   * Settles a ferret whose pane the runner PROVED dead but KEPT (`Runner.exited`: `remain-on-exit`, `pane_dead` 1), the
   * way {@link FerretsService.settleGone} settles a vanished one: a COMPARE-AND-SET under the ferret's own queue, only
   * while it is still live on exactly `handle`, and `stillExited` asked AGAIN inside the queue (a relaunch that ran
   * while this waited may have put a live pane on the same handle). An owner's stop wins by construction: it runs in the
   * same queue and leaves the record `stopped`, so this answers false. The end is {@link endOfExit}: its cause carries
   * the exit status or signal only, and the journal says the same: what the pane showed is kept as the ferret's stored
   * last screen (read back only through `lastSnapshot`), never on either. Nothing is killed or launched; the dead pane is cleared by the next launch. True only when it landed.
   */
  async settleExited(
    ferret: FerretId,
    handle: string,
    exit: RunnerExit,
    from: string,
    stillExited: () => Promise<boolean>,
  ) {
    return await this.serial.run(ferret, async () => {
      await this.ports.ready?.();
      const record = this.registry.get(ferret);
      // An end nobody chose on a login that has ended is `login_ended`, which outranks `failed`: nothing revives it in place.
      const end = endOfExit(exit, { loginEnded: this.loginEnded.isEnded(record?.login) });
      if (record?.machine !== undefined) return false;
      if (record === undefined || (record.state !== 'working' && record.state !== 'idle') || record.handle !== handle)
        return false;
      if (!(await stillExited().catch(() => false))) return false;
      this.ports.stopping?.(ferret);
      this.stopListeners.tell(ferret, 'ended', handle);
      // What the pane still shows is kept as the stored last screen (0600, its own folder, masked again on every read),
      // never on the cause or in the journal: both are served to every caller. Best effort and bounded, like a stop's.
      const runner = this.ports.runner(ferret);
      if (runner !== undefined) await this.keepLastScreen(ferret, runner, handle as RunnerHandle, true);
      await this.settle(record, 'stopped', 'stopped', end.cause);
      await this.ports.history?.(ferret, 'session.exited', {
        reason: end.reason,
        from,
        status: end.status,
        pane: 'dead',
        exitCode: exit.status ?? null,
        signal: exit.signal ?? null,
      });
      return true;
    });
  }

  /**
   * Whether this ferret's runtime can start NOW, without touching it: its runtime (or the login it names) resolves and may
   * be spent, its harness and runner are on, and its login is usable (signed in, readable). A restart asks this BEFORE it
   * replaces a live pane, so a login that needs sign-in leaves the ferret running and the restart waits for the owner to
   * sign it in, instead of stopping a harness that could not start again. Only reads.
   */
  async startable(ferret: FerretId): Promise<Result<void, StartFailure>> {
    const found = this.registry.get(ferret);
    if (found === undefined) return failed('failed', `no ferret `);
    const account = await this.resolveRuntime(
      found.runtime,
      { harness: found.harness, relaunch: true },
      found.login,
      launchMode(effectiveMode(found, this.registry.detailsOf(found.id))),
    );
    if (!account.ok) return account;
    const record = account.value === undefined ? found : withLogin(found, account.value.login);
    if (this.ports.harness(record.harness) === undefined)
      return failed(
        'harness_unavailable',
        `Agent ${record.harness} is no longer available, so this ferret cannot restart.`,
      );
    if (this.ports.runner(ferret) === undefined) return failed('runner_unavailable', 'no runner plugin is on');
    const cannotStart = await this.runnerCannot(this.ports.runner(ferret));
    if (cannotStart !== undefined) return failed('runner_unavailable', cannotStart);
    return await this.loginUsable(record);
  }

  /**
   * Revives a stopped ferret. A `message` is recorded with today's `session.resumed` event; delivering it into the
   * conversation is the Conversation's (not wired in this build).
   */
  async resume(
    ferret: FerretId,
    message: string | undefined,
    options: ServiceResumeOptions,
  ): Promise<Result<FerretId, StartFailure>> {
    const confirmRestore = options.confirmRestore;
    // A restart ends the pane as a stop does, so it waits behind no message that is not typed yet either; its own turn may be typed. One
    // that could not start again calls nothing off, for the ferret is to run on; nor does a move, whose target is judged only in the queue.
    // It takes its place in the queue at once and looks beside it, so a stop pressed after it still comes after it.
    let begin: (() => void) | undefined;
    let begun = false;
    if (options.replaceLiveTerminal === true && options.target === undefined && this.stopFirst.waits(ferret))
      void this.startable(ferret).then(
        look => {
          if (look.ok && !begun) begin = this.stopFirst.ahead(ferret);
        },
        () => undefined,
      );
    return await this.serial.run(ferret, async () => {
      begun = true;
      begin?.();
      await this.ports.ready?.();
      this.requireTokens();
      try {
        return await resumeUnderCutOff(
          (await this.isCutOff(ferret)) ? 'restore' : 'proceed',
          {
            confirm: confirmRestore,
            unconfirmed: () =>
              new ResumeRefusal({
                code: 'refused',
                reason: 'only a confirmed owner resume may restore a cut-off ferret',
              }),
            // The document's mark is cleared FIRST: one that fails leaves the directory's mark in place (still cut off).
            restore: async () => {
              await this.ports.cutOffMark?.restore(ferret);
              this.tokens.restore(ferret);
              try {
                await this.ports.saveTokens(this.tokens.snapshot());
              } catch (error) {
                this.tokens.cutOff(ferret, this.ports.now());
                await this.ports.saveTokens(this.tokens.snapshot());
                await this.ports.cutOffMark?.cutOff(ferret);
                throw error;
              }
            },
            markAgain: async () => {
              this.tokens.cutOff(ferret, this.ports.now());
              await this.ports.saveTokens(this.tokens.snapshot());
              await this.ports.cutOffMark?.cutOff(ferret);
            },
          },
          async () => {
            const result = await this.resumeHeld(ferret, message, options);
            if (!result.ok) throw new ResumeRefusal(result.error);
            return result;
          },
        );
      } catch (error) {
        if (error instanceof ResumeRefusal) return err(error.failure);
        throw error;
      }
    });
  }

  /** Whether the ferret's last stop is still unconfirmed (its document says `kill_failed`); a read that fails says yes. */
  private async stopFenced(ferret: FerretId): Promise<boolean> {
    return (await this.ports.stopUnconfirmed?.(ferret).catch(() => true)) === true;
  }

  /** Why a resume is refused over a stop nobody confirmed (`restart-guards.ts`), or `undefined`: a read that fails refuses too. */
  private async stopUnconfirmedRefusal(ferret: FerretId): Promise<string | undefined> {
    try {
      return (await this.ports.stopUnconfirmed?.(ferret)) === true ? STOP_UNCONFIRMED(ferret) : undefined;
    } catch {
      return `whether the last stop of ${ferret} was confirmed could not be read, so it was not resumed`;
    }
  }

  /**
   * Whether the ferret's harness would REFUSE the resume a move onto `target` makes, asked read-only and BEFORE any live pane is
   * stopped (a launch that refuses AFTER the stop leaves a working ferret stopped). The login is the one `target`'s runtime
   * resolves to, the very resolution the launch uses. `undefined`: it would go, or there is nothing to ask (no conversation,
   * a harness without the question, a resume the service refuses by itself). A question that throws is a refusal, never a yes.
   */
  async resumeRefusal(ferret: FerretId, target: ResumeTarget | undefined): Promise<string | undefined> {
    const found = this.registry.get(ferret);
    if (found === undefined || !hasLocalFolder(found)) return undefined;
    const record = target === undefined ? found : this.retarget(found, target);
    if (typeof record === 'string') return undefined;
    if (this.ports.harness(record.harness)?.resumeRefusal === undefined || record.harnessConversation === undefined)
      return undefined;
    // No try/catch here on purpose: `resolveRuntime` answers "not ok" for anything it cannot resolve and does not throw. Should
    // something throw all the same, the move ends with an error BEFORE the stop: nothing was changed, and the question is never
    // answered with a yes. `resumeRefusalOn` keeps its own catch (the harness's question may break) and the UNJUDGED sentence.
    const resolved = await this.resolveRuntime(
      record.runtime,
      { harness: record.harness, relaunch: true },
      record.login,
      launchMode(effectiveMode(record, this.registry.detailsOf(record.id))),
    );
    if (!resolved.ok) return undefined;
    return await this.resumeRefusalOn(resolved.value === undefined ? record : withLogin(record, resolved.value.login));
  }

  /**
   * The account the ferret's login signs in as, or `undefined` (no login, no way to read it, or a read that breaks: the harness then
   * judges the conversation without it). The ONE place a login's account is read, for the question before a move AND the launch.
   */
  private async loginAccountOf(record: FerretRecord): Promise<LoginAccount | undefined> {
    return record.login === undefined
      ? undefined
      : await this.ports.loginAccount?.(record.login, record.harness).catch(() => undefined);
  }

  /** The harness's own refusal of resuming `record`'s conversation on its login, or `undefined`; a question that breaks is a refusal. */
  private async resumeRefusalOn(record: FerretRecord): Promise<string | undefined> {
    const harness = this.ports.harness(record.harness);
    const conversation = record.harnessConversation;
    if (harness?.resumeRefusal === undefined || conversation === undefined || !hasLocalFolder(record)) return undefined;
    try {
      const home = await this.home(record, harness);
      if (!home.ok) return undefined;
      const account = await this.loginAccountOf(record);
      const spec: LaunchSpec = {
        ferret: record.id,
        name: record.name,
        role: record.role,
        harness: record.harness,
        ...(record.runtime === undefined ? {} : { runtime: record.runtime }),
        ...(record.login === undefined ? {} : { login: record.login }),
        ...(account === undefined ? {} : { account }),
        folder: record.folder as FencedPath,
        home: home.value,
        instructions: [],
        parts: [],
      };
      return await harness.resumeRefusal(spec, conversation);
    } catch {
      return RESUME_UNJUDGED;
    }
  }

  private async resumeHeld(
    ferret: FerretId,
    message: string | undefined,
    options: ServiceResumeOptions,
  ): Promise<Result<FerretId, StartFailure>> {
    await this.ports.ready?.();
    // A mark from an EARLIER relaunch (a plain resume or a revive whose program ended) is nobody's to read: this relaunch starts clean.
    this.endedAtStartOf.delete(ferret);
    const found = this.registry.get(ferret);
    if (found === undefined) return failed('refused', `no ferret ${ferret}`);
    if (options.expect !== undefined && !options.expect(found)) return failed('refused', NO_LONGER_OWED);
    // No folder here is the same fact as a machine there (the record's schema), and is what the launch below needs.
    if (!hasLocalFolder(found)) return resumeOnMachine();
    const unconfirmed = await this.stopUnconfirmedRefusal(ferret);
    if (unconfirmed !== undefined) return failed('refused', unconfirmed);
    const unsent = options.sendFirst === true ? await this.unsentFirst(found) : undefined;
    if (options.sendFirst === true && unsent?.standing !== 'unclaimed') return failed('refused', NO_FIRST_MESSAGE);
    if (unsent !== undefined && found.state !== 'stopped') return await this.handUnsentFirst(found, unsent);
    // A plain resume of a running ferret is the send shortcut: nothing to relaunch. Only a move gives it up, and then
    // the live pane is stopped first (never a second pane beside it).
    const replacing = found.state !== 'stopped';
    if (replacing && options.replaceLiveTerminal !== true) {
      tellDecided(options, 'running');
      return ok(ferret);
    }
    // YOUR STOP STICKS: only the owner starts a ferret the owner stopped; asked before anything is written or launched.
    const reviver = reviveActorOf(options);
    // A person's new words start the ferret by themselves: an older first message is left unsent, never typed before them.
    const ownWords = reviver.kind === 'owner' && options.automatic !== true && (message?.trim() ?? '') !== '';
    const leaves = options.leaveFirst === true || ownWords;
    const stuck = await this.ports.causes?.refusal(ferret, reviver);
    if (stuck !== undefined) return failed('refused', stuck);
    // Judge the target, admission and launch preconditions before stopping a live pane.
    const target = options.target;
    const retargetedRecord = target === undefined ? found : this.retarget(found, target);
    if (typeof retargetedRecord === 'string') return failed('refused', retargetedRecord);
    // A record that has a runtime is relaunched the way a start by that runtime is: the SAME resolution gives the
    // harness and login (a converted record carries a runtime and no login), so a relaunch is never signed out and a
    // runtime that cannot serve refuses by name BEFORE a working pane is released.
    const account = await this.resolveRuntime(
      retargetedRecord.runtime,
      { harness: retargetedRecord.harness, relaunch: true },
      retargetedRecord.login,
      launchMode(effectiveMode(retargetedRecord, this.registry.detailsOf(retargetedRecord.id))),
    );
    if (!account.ok) return account;
    const onAccount = (record: FerretRecord): FerretRecord =>
      account.value === undefined ? record : withLogin(record, account.value.login);
    const retargeted = onAccount(retargetedRecord);
    // Bind and judge the folder now: later verification alone cannot catch an earlier swap into the state home.
    const bound = await this.bindLaunchFolder(found.folder, options.origin, found.birth);
    if (!bound.ok) return bound;
    return await this.worktreeFolders.launch(
      bound.value?.realPath ?? found.folder,
      () => failed('refused', 'a worktree move is in progress in this folder'),
      async () => {
        const { decision, fast, notice } = await decideResume(
          input => this.ports.decide(input),
          {
            ferret,
            name: retargeted.name,
            role: retargeted.role,
            ...(retargeted.parent === undefined ? {} : { parent: retargeted.parent }),
            ...(retargeted.pack === undefined ? {} : { pack: retargeted.pack }),
            harness: retargeted.harness,
            ...(retargeted.runtime === undefined ? {} : { runtime: retargeted.runtime }),
            ...(retargeted.login === undefined ? {} : { login: retargeted.login }),
            folder: found.folder,
            by: 'resume',
          },
          target === undefined
            ? { live: this.ports.session?.launchFast?.(ferret), recorded: this.registry.detailsOf(ferret)?.options }
            : undefined,
        );
        if (!decision.allow) return refusedBy(decision);
        // The runner may say it cannot start a ferret now (no tmux). Asked BEFORE anything is staged, the cause or the record is
        // written: a refused revive leaves the ferret as it was, however many times a Warden revival asks.
        const cannotRevive = await this.runnerCannot(this.ports.runner(ferret));
        if (cannotRevive !== undefined) return failed('runner_unavailable', cannotRevive);
        let prepared: PreparedLaunch | undefined;
        if (replacing) {
          const ready = await this.launchable(retargeted);
          if (!ready.ok) return ready;
          // ASKED ANEW, right before the live pane is let go: a conversation that changed since a move first asked (a subagent
          // started in between) is refused HERE, with the ferret still alive where it is and nothing written.
          const refused = await this.resumeRefusalOn(retargeted);
          if (refused !== undefined) return failed('refused', refused);
          if (this.ports.harness(retargeted.harness)?.stagesRelaunch === true) {
            const staged = await this.prepareLaunch(
              retargeted,
              undefined,
              retargeted.harnessConversation,
              { value: fast },
              true,
              target === undefined ? undefined : movedLaunchOptions(this.registry.detailsOf(ferret)?.options, target),
            );
            if (!staged.ok) return staged;
            prepared = staged.value;
          }
        }
        await options.committed?.();
        // Everything that can refuse has passed: the cause is on disk before the live pane is released or the record written.
        const unwritten = await this.ports.causes?.begin(ferret, 'revive', reviver, reviveReason(options, replacing));
        if (unwritten !== undefined) return failed('refused', unwritten);
        const settled = replacing ? await this.releaseLive(found) : found;
        const after = replacing ? await options.afterPane?.().catch(() => undefined) : undefined;
        const words = after === undefined ? message : [message, after].filter(Boolean).join('\n\n');
        // The target is written with the record's `starting` state, then launched: one owner of the runtime, login and harness.
        const record =
          target === undefined
            ? // Resume the proved conversation; a move supplies its own target conversation.
              await this.withProvedConversation(onAccount(settled))
            : onAccount(this.retarget(settled, target) as FerretRecord);
        const { cause: _ended, ...revived } = record;
        const starting: FerretRecord = { ...revived, state: 'starting', stateAt: this.ports.now() };
        // Persist the target's model/effort in details, dropping fast; a later retry uses the same target.
        if (target !== undefined) await this.moveOptions(ferret, target);
        await this.updateDetails(ferret, current => launchDetails(current, fast, notice));
        await this.write(starting, settled.state, 'state');
        // Once committed as starting under the ferret queue, this message belongs to the relaunch.
        tellDecided(options, 'relaunching');
        const author = resumeTurnAuthor(options.actor ?? 'unknown');
        const resumed = await this.launch(
          starting,
          undefined,
          record.harnessConversation,
          'resume',
          {
            ...(words === undefined ? {} : { message: words }),
            mode: launchMode(starting.mode),
            ...(author === undefined ? {} : { by: author }),
          },
          {
            carried: options.onCarried,
            bound: bound.value,
            fast: { value: fast },
            prepared,
            ...(unsent !== undefined
              ? { owesFirst: unsent }
              : found.handle !== undefined || found.cause === undefined
                ? {}
                : found.cause.kind === 'start_failed' && !leaves
                  ? { owesFirst: 'refused' as const }
                  : found.cause.kind === 'start_failed' || found.cause.kind === 'stopped'
                    ? { owesFirst: 'stopped' as const }
                    : {}),
          },
        );
        if (resumed.ok) {
          const text = words?.trim();
          await this.ports.history?.(ferret, 'session.resumed', {
            ...(text === undefined || text === '' ? {} : { message: text }),
            ...(options.automatic === true ? { automatic: true } : {}),
            ...(options.replaceLiveTerminal === true ? { replacedLiveTerminal: true } : {}),
          });
        }
        return resumed;
      },
    );
  }

  /**
   * Adopts a live process by its runner handle WITHOUT restarting it (spine D15): the runner confirms the handle is
   * a live ferret pane, and the record takes the handle and `working`. No token is issued: the adopted process keeps
   * the bearer it was started with, which `tokens.json` already holds. It launches nothing, and it may only TIGHTEN the
   * record's birth, never loosen it (the admitted caller's origin is required, no default):
   *  - a birth already on the record is kept, whoever attaches: it is the one fact every later launch is fenced on;
   *  - a record with no birth attached by an AGENT origin is stamped `agent`;
   *  - a record with no birth attached by a PERSON or the DAEMON stays without one, so it stays fenced (a doubt fences).
   */
  async attach(ferret: FerretId, handle: RunnerHandle, origin: LaunchOrigin): Promise<Result<FerretId, StartFailure>> {
    const record = this.registry.get(ferret);
    if (record === undefined) return failed('refused', `no ferret ${ferret}`);
    const runner = this.ports.runner(ferret);
    if (runner === undefined) return failed('runner_unavailable', 'no runner plugin is on');
    const reader = this.ports.harness(record.harness)?.screenReader;
    const adopted = await runner.attach(handle, record.harness, reader, ferret);
    if (!adopted.ok) return failed('failed', `the runner would not adopt ${handle}: ${adopted.error}`);
    const { cause: _ended, ...revived } = record;
    const working: FerretRecord = {
      ...revived,
      state: 'working',
      handle: adopted.value.handle,
      stateAt: this.ports.now(),
      ...(record.birth === undefined && originIsAgent(origin) ? { birth: birthOf(origin) } : {}),
    };
    await this.write(working, record.state, 'state');
    return ok(ferret);
  }

  async sitrep(ferret: FerretId): Promise<Sitrep | undefined> {
    const summary = this.registry.summary(ferret);
    if (summary === undefined) return undefined;
    const sources = this.ports.sitrepSources();
    const lines = (
      await Promise.all(sources.map(source => source.lines(ferret).catch(() => [] as readonly SitrepLine[])))
    ).flat();
    const blockers = await this.ports.asks
      .find({ in: `ferret:${ferret}`, state: ['open'], type: BLOCKER_KINDS, limit: SITREP_BLOCKERS_MAX })
      .then(async page => [
        ...page.rows.map(ask => ask.id as string),
        // Asked with another ferret's open one: it waits for that answer too.
        ...((await this.ports.asks.standingItems?.(ferret)) ?? []),
      ])
      .catch(() => [] as string[]);
    return { ferret: summary, lines, blockers };
  }

  /**
   * Renames a ferret (today's `SessionRenameService`, reduced to the record and its details): a new first name, a new
   * task title, or both. A running ferret's name is unique; the title is free-form and kept in `details.json`.
   */
  async rename(
    ferret: FerretId,
    change: { readonly name?: string; readonly title?: string },
  ): Promise<Result<FerretSummary, RenameRefusal>> {
    const record = this.registry.get(ferret);
    if (record === undefined) return err({ failure: 'not_found', message: `no ferret ${ferret}` });
    const name = change.name?.trim();
    let claimed: string | undefined;
    let keep = false;
    if (name !== undefined) {
      const holder = this.registry.nameHolder(name);
      if (holder !== undefined && holder !== ferret)
        return err({ failure: 'taken', message: `the name ${name} is held by running ferret ${holder}` });
      // Renaming to the callsign the ferret already answers to is a no-op claim (it keeps its current name); any other
      // name, a non-canonical one included, goes through the ledger, which refuses an invalid one.
      const canonical = normalizeCallsign(name);
      const unchanged = canonical !== null && canonical === normalizeCallsign(record.name);
      if (unchanged) keep = true;
      else if (this.ports.claims !== undefined) {
        const allocated = await this.ports.claims.allocate({ ownerId: ferret, nowMs: this.nowMs(), requested: name });
        if (!allocated.ok)
          return err({
            failure: RENAME_REFUSALS[allocated.error.code],
            message:
              allocated.error.code === 'callsign_taken'
                ? `another agent on this machine is already called ${displayAgentName(normalizeCallsign(name) ?? name)} — choose a different name`
                : allocated.error.message,
          });
        claimed = allocated.claim.callsign;
      }
    }
    const title = change.title?.trim();
    if (title !== undefined) {
      // An emptied title clears the task (and who chose it); any other one is the owner's and nothing replaces it.
      await this.updateDetails(ferret, current => {
        const { title: _before, titleSource: _by, ...rest } = current ?? {};
        return title === '' ? rest : { ...rest, title, titleSource: 'owner' };
      });
    }
    if (name !== undefined) {
      try {
        await this.write({ ...record, name: claimed ?? (keep ? record.name : name) }, record.state, 'renamed');
      } catch (error) {
        // The reservation was taken for a rename that never landed; holding it would park the name.
        if (claimed !== undefined) await this.ports.claims?.release(claimed, ferret).catch(() => undefined);
        throw error;
      }
    } else this.ports.changed({ ferret, state: record.state, previous: record.state, change: 'renamed' });
    return ok((await this.get(ferret)) as FerretSummary);
  }

  /**
   * Offers a title made from the conversation (`LifecycleApi.adoptTitle`): written only while the ferret's title is not
   * the owner's, and recorded as `auto`. In-process only (no route). Control characters and length are normalized exactly
   * as a title is anywhere else, so what is stored is what `formatSessionTitle` would show.
   */
  async adoptTitle(ferret: FerretId, offered: string): Promise<'adopted' | 'kept'> {
    const record = this.registry.get(ferret);
    if (record === undefined) return 'kept';
    const parsed = FerretTitleSchema.safeParse(formatSessionTitle(offered));
    if (!parsed.success) return 'kept';
    // The owner check and the write are one step on the details queue: a Rename that started first has landed by now.
    const written = await this.updateDetails(ferret, details => {
      if (details?.title !== undefined && details.titleSource === 'owner') return undefined;
      if (parsed.data === details?.title) return undefined;
      return { ...details, title: parsed.data, titleSource: 'auto' };
    });
    if (!written) return 'kept';
    this.ports.changed({ ferret, state: record.state, previous: record.state, change: 'renamed' });
    return 'adopted';
  }

  /** What a ferret may control: `limits.yaml` read fresh (the body is in `insights.ts`). */
  async agentControl(ferret: FerretId): Promise<AgentControl> {
    return await agentControl(this.core, ferret);
  }

  /** What a ferret spent, through its harness; PARTIAL (`undefined`), never zero (`insights.ts`). */
  async turnUsage(ferret: FerretId, since?: Instant): Promise<readonly TurnUsage[] | undefined> {
    return await turnUsage(this.core, ferret, since);
  }

  /** `limits.yaml` as it is in effect now (`insights.ts`). */
  async effectiveLimits(): Promise<LimitsFile> {
    return await effectiveLimits(this.core);
  }

  /** Revokes a ferret's token (owner only at the route; `insights.ts`). */
  async revokeToken(ferret: FerretId): Promise<boolean> {
    return await revokeToken(this.core, ferret);
  }

  /**
   * The record on the move's target: its runtime, harness and conversation (a fresh start has none), with the previous
   * login and conversation gone, or why the target cannot be recorded.
   */
  private retarget(record: FerretRecord, target: ResumeTarget): FerretRecord | string {
    const runtime = FerretRecordSchema.shape.runtime.safeParse(target.runtime);
    const conversation = FerretRecordSchema.shape.harnessConversation.safeParse(target.conversation);
    const startOptions = FerretDetailsSchema.shape.options.unwrap().shape;
    const model = startOptions.model.safeParse(target.model);
    const effort = startOptions.effort.safeParse(target.effort);
    if (
      !runtime.success ||
      !conversation.success ||
      !model.success ||
      !effort.success ||
      this.ports.harness(target.harness) === undefined
    )
      return 'the runtime this ferret is moving onto is not one Ferrets can record';
    const { login: _previous, harnessConversation: _before, ...rest } = record;
    return {
      ...rest,
      harness: target.harness,
      ...(runtime.data === undefined ? {} : { runtime: runtime.data }),
      ...(conversation.data === undefined ? {} : { harnessConversation: conversation.data }),
    };
  }

  /**
   * Writes a move's start options into the ferret's details: the target's model (absent leaves the options' model) and
   * effort together (absent drops the previous runtime's effort), and no fast mode — the move drops it with the effort's
   * launch record, because the target is another login whose model may have none.
   */
  private async moveOptions(ferret: FerretId, target: ResumeTarget): Promise<void> {
    await this.updateDetails(ferret, before => {
      const options = movedLaunchOptions(before?.options, target);
      if (JSON.stringify(options) === JSON.stringify(before?.options ?? {})) return undefined;
      return { ...before, options };
    });
  }

  /**
   * What a launch would refuse for without starting anything, asked before a live pane is given up: a cut-off ferret, a
   * harness or runner that is off, a home the harness will not name (or names for another ferret). None of it writes.
   */
  private async launchable(record: FerretRecord): Promise<Result<void, StartFailure>> {
    this.requireTokens();
    if (await this.isCutOff(record.id))
      return failed('refused', 'the owner cut off this ferret; a confirmed owner resume is required');
    const harness = this.ports.harness(record.harness);
    if (harness === undefined) return failed('harness_unavailable', `${record.harness} is off`);
    if (this.ports.runner(record.id) === undefined) return failed('runner_unavailable', 'no runner plugin is on');
    const home = await this.home(record, harness);
    if (!home.ok) return home;
    return await this.loginUsable(record);
  }

  /**
   * The login reads a launch makes AFTER a live pane is gone, made first (they only read): a login that cannot be used
   * refuses a relaunch while the old harness still runs, never once it is stopped. Nothing with no login.
   */
  private async loginUsable(record: FerretRecord): Promise<Result<void, StartFailure>> {
    // A login Logins has said ended is not usable, whatever its file still parses as: a revive or restart waits for a sign-in.
    if (this.loginEnded.isEnded(record.login))
      return failed('login_unavailable', `the login ${record.login} has ended; sign it in again`);
    for (const read of [
      async () => await this.loginEnvironment(record),
      async () => await this.loginLaunchEnvironment(record),
      async () => await launchCredentials(record, this.ports),
    ]) {
      const answer = await read();
      if (!answer.ok) return failed('login_unavailable', answer.error);
    }
    return ok(undefined);
  }

  /**
   * The record with the conversation its harness PROVES its last launch wrote (`Harness.provedConversation`: Codex names
   * its conversation after launch, so a start records none), written as `harnessConversation` and a `correlated`
   * transcript so the next resume names it. Idempotent: a record that already names one is returned as it is, and so is
   * one whose harness proves nothing (Claude Code names its conversation at launch) or cannot tell (any doubt, an error,
   * an id or a transcript that does not parse). The id is journalled once, as `session.conversation_recorded`.
   */
  private async withProvedConversation(record: FerretRecord): Promise<FerretRecord> {
    if (record.harnessConversation !== undefined) return record;
    const found = await this.ports
      .harness(record.harness)
      ?.provedConversation?.(record.id)
      .catch(() => undefined);
    if (found === undefined) return record;
    const id = FerretRecordSchema.shape.harnessConversation.safeParse(found.id);
    const transcript = TranscriptProvenanceSchema.safeParse({
      v: 1,
      home: found.home,
      harnessSessionId: found.id,
      identity: 'correlated',
      file: found.file,
      resolvedAt: this.ports.now(),
    });
    if (!id.success || id.data === undefined || !transcript.success) return record;
    const recorded: FerretRecord = { ...record, harnessConversation: id.data, transcript: transcript.data };
    await this.write(recorded, record.state, 'state');
    await this.ports
      .history?.(record.id, 'session.conversation_recorded', { conversation: id.data })
      .catch(() => undefined);
    return recorded;
  }

  /**
   * Stops a LIVE ferret's pane so a move can relaunch it (never a second pane beside the first): the same harness stop
   * as `stop`, settled as stopped. Refuses, leaving the ferret as it was, when the harness or runner to stop it is off.
   */
  private async releaseLive(record: FerretRecord): Promise<FerretRecord> {
    this.ports.stopping?.(record.id);
    this.stopListeners.tell(record.id, 'replace', record.handle);
    const harness = this.ports.harness(record.harness);
    const runner = this.ports.runner(record.id);
    if (record.handle !== undefined && (harness === undefined || runner === undefined))
      throw new ApiError(
        503,
        'the harness or runner needed to replace this ferret\x27s pane is unavailable',
        'plugin_unavailable',
      );
    if (record.handle !== undefined && harness !== undefined && runner !== undefined) {
      // A record whose own terminal is already gone (a converted v4 ferret's pane id, one from before a server restart)
      // has nothing to stop: its handle can now name ANOTHER ferret's pane, which a stop through it would end.
      if (!(await this.terminalGone(record.id, runner))) {
        await this.keepLastScreen(record.id, runner, record.handle as RunnerHandle);
        await harness.stop(record.id, record.handle as RunnerHandle, runner, 'now');
      }
    }
    // The conversation's lease is HANDED to the ferret, never freed: between this pane's death and the relaunch's claim a
    // terminal's `claude --resume` could otherwise take the conversation and leave two writers (a failed relaunch
    // releases it, as a stop does).
    await this.settle(record, 'stopped', 'stopped', { kind: 'stopped' }, true);
    if (record.harnessConversation !== undefined && this.ports.leases !== undefined)
      await claimConversationLease(this.ports.leases, record.id, record.harnessConversation);
    return this.registry.get(record.id) as FerretRecord;
  }

  /** Whether the runner PROVES this ferret's own terminal is not there. Anything that proves nothing is `false`. */
  private async terminalGone(ferret: FerretId, runner: Runner): Promise<boolean> {
    return (await runner.gone?.(ferret).catch(() => false)) === true;
  }

  /**
   * Today's order: the final frame is captured first, then the pane is stopped (every stop, `signal done`'s completion,
   * a Warden or budget stop and a pane a move replaces all come through here). Best effort: whatever the capture does,
   * the stop goes on.
   */
  private async keepLastScreen(
    ferret: FerretId,
    runner: Runner,
    handle: RunnerHandle,
    deadPane = false,
  ): Promise<void> {
    await this.ports.lastSnapshot?.(ferret, runner, handle, deadPane).catch(() => undefined);
  }

  /** A caller that is a ferret reaches only itself and its helpers (the same rule as stop and resume). */
  private requireMayTouch(caller: FerretId | undefined, target: FerretId): void {
    if (caller !== undefined && !this.registry.mayTouch(caller, target))
      throw new ApiError(403, `a ferret acts only on itself and its helpers, and ${target} is neither`, 'forbidden');
  }

  /** The read-only door to a transcript (`FerretsApi.reading`): never brings an archived ferret back. */
  async reading(ferret: FerretId, caller?: FerretId): Promise<FerretReading | undefined> {
    return await openReading(
      { ...this.core, archivedRecord: async id => await this.core.ports.archivedRecord?.(id) },
      ferret,
      caller,
    );
  }

  /** The harness seam: the pane side of message delivery, built in `harness-facade.ts` from what Ferrets holds here. */
  async harness(ferret: FerretId, caller?: FerretId): Promise<FerretHarness | undefined> {
    return await openHarness(
      {
        ...this.core,
        stopFirst: this.stopFirst,
        keyGuard: {
          exclusive: (id, work) => this.exclusive(id, work),
          withinDeadline: (answer, late) => this.withinDeadline(answer, late, 2_000),
          monotonicMs: () => performance.now(),
        },
      },
      ferret,
      caller,
    );
  }

  /** A ferret's turn documents, bound to it (`turns.ts`). */
  async turns(ferret: FerretId, caller?: FerretId): Promise<FerretTurns | undefined> {
    return await turns(this.core, ferret, caller);
  }

  /** What the ferret's pane is asking right now (`turns.ts`). */
  async prompt(ferret: FerretId, caller?: FerretId): Promise<FerretPrompt | undefined> {
    return await prompt(this.core, ferret, caller);
  }

  /** A ferret's OWN compaction trigger (`compact-at.ts`). */
  async compactAt(ferret: FerretId, caller?: FerretId): Promise<CompactAt | undefined> {
    return await compactAt(this.core, ferret, caller);
  }

  /** Records a ferret's own compaction trigger (`compact-at.ts`). */
  async setCompactAt(ferret: FerretId, value: unknown, caller?: FerretId): Promise<void> {
    await setCompactAt(this.core, ferret, value, caller);
  }

  /** Every ferret and the runtime it launched as (`runtime-records.ts`). */
  async runtimeRecords(): Promise<readonly FerretRuntimeRecord[]> {
    return await runtimeRecords(this.core);
  }

  /** Re-points every ferret on a renamed runtime (`runtime-records.ts`). */
  async repointRuntime(rename: FerretRuntimeRename): Promise<number> {
    return await repointRuntime(this.core, rename);
  }

  /** The ferret's stored last screen, masked again on this read (`turns.ts`). */
  async lastSnapshot(ferret: FerretId, caller?: FerretId): Promise<string | undefined> {
    return await lastSnapshot(this.core, ferret, caller);
  }

  /** The turn watch recorded a turn change (`turns.ts`). */
  async turnObserved(ferret: FerretId, turn: 'working' | 'your-turn' | 'needs-input'): Promise<void> {
    await turnObserved(this.core, ferret, turn);
  }

  /** The turn watch found a turn that began and ended between two looks (`turns.ts`). */
  async turnPassed(ferret: FerretId, over: string): Promise<void> {
    await turnPassed(this.core, ferret, over);
  }

  async move(
    ferret: FerretId,
    runtime: string,
    options: MoveOptions,
    caller?: FerretId,
  ): Promise<Result<FerretSummary, MoveFailure>> {
    await this.ports.ready?.();
    if (this.registry.get(ferret) === undefined) return err({ code: 'not_found', reason: `no ferret ${ferret}` });
    this.requireMayTouch(caller, ferret);
    if (this.ports.move === undefined)
      return err({
        code: 'plugin_unavailable',
        reason: 'Moving a ferret is not built yet in this version of Ferretry.',
      });
    try {
      await this.ports.move(ferret, runtime, options);
    } catch (error) {
      if (error instanceof SessionMoveError)
        return err({
          code: error.failure,
          reason: error.message,
          ...(error.atWork ? { atWork: true as const } : {}),
        });
      if (error instanceof ApiError && error.code === 'plugin_unavailable')
        return err({ code: 'plugin_unavailable', reason: error.message });
      throw error;
    }
    // Read back through the same reader every other surface uses.
    return ok((await this.get(ferret)) as FerretSummary);
  }

  private requireTokens(): void {
    if (!this.tokens.isAvailable())
      throw new ApiError(503, 'the ferret credential state cannot be read safely', 'credential_state_unavailable');
  }

  /** The owner's pins and the tags; one that cannot be read is "none" (each is a mark, never what anything is allowed). */
  private async marks(): Promise<FerretMarks> {
    const [pinned, tags] = await Promise.all([
      this.ports.pinnedAt?.().catch(() => undefined),
      this.ports.tags?.().catch(() => undefined),
    ]);
    return { pinned: pinned ?? new Map(), tags: tags ?? new Map() };
  }

  private mark(summary: FerretSummary, marks: FerretMarks): FerretSummary {
    return this.marker(summary, marks) as FerretSummary;
  }

  /** The label the spawn stamp forced is the record's too (`withStampedLabel`); a ferret that already says it is left alone. */
  private async carryLabel(ferret: FerretId, label: string | undefined | void): Promise<void> {
    await this.updateDetails(ferret, current => withStampedLabel(current, label ?? undefined));
  }

  /**
   * One read-modify-write of a ferret's details, on its details queue: `change` sees the details as the writer before it
   * left them and returns what to store, or `undefined` to store nothing. True when something was written.
   */
  private async updateDetails(
    ferret: FerretId,
    change: (current: FerretDetails | undefined) => FerretDetails | undefined,
  ): Promise<boolean> {
    return await this.detailsQueue.run(ferret, async () => {
      const next = change(this.registry.detailsOf(ferret));
      if (next === undefined) return false;
      await this.saveDetails(ferret, next);
      return true;
    });
  }

  private async saveDetails(ferret: FerretId, details: FerretDetails): Promise<void> {
    await this.ports.saveDetails?.(ferret, details);
    this.registry.putDetails(ferret, details);
  }

  /** One launch, registered in the shared launch gate for as long as it runs and released however it ends. */
  private async launch(
    record: FerretRecord,
    prompt: string | undefined,
    conversation: string | undefined,
    kind: 'start' | 'resume',
    revive?: ReviveTurnRequest,
    extras: LaunchExtras = {},
  ): Promise<Result<FerretId, StartFailure>> {
    const registration = this.ports.launches?.register(record.id as unknown as SessionId);
    try {
      return await this.launchUngated(record, prompt, conversation, kind, revive, extras);
    } finally {
      registration?.release();
    }
  }

  private async launchUngated(
    record: FerretRecord,
    prompt: string | undefined,
    conversation: string | undefined,
    kind: 'start' | 'resume',
    revive?: ReviveTurnRequest,
    extras: LaunchExtras = {},
  ): Promise<Result<FerretId, StartFailure>> {
    const { attached = [], carried, notInWardenTree, bound, fast, prepared, relocated, owesFirst } = extras;
    const created = new Set<RunnerHandle>();
    let runner: Runner | undefined;
    let failure: StartFailure;
    let turn: PendingTurn | undefined;
    let step: LaunchStep = 'session';
    // A START that names a conversation is an explicit continue: it never falls back to a fresh conversation.
    const said: LaunchSaid = kind === 'start' ? { requireConversation: true } : {};
    if (relocated !== undefined) said.relocated = relocated;
    try {
      const session = extras.relocated?.pending
        ? ok(undefined)
        : await this.sessionStep(record, kind, prompt, revive, attached, notInWardenTree, owesFirst, said);
      if (!session.ok) return await this.abandon(record, session.error.code, session.error.reason);
      turn = session.value;
      step = 'runner';
      runner = this.ports.runner(record.id);
      if (runner === undefined) return await this.abandon(record, 'runner_unavailable', 'no runner plugin is on');
      const tracked = new Proxy(runner, {
        get(target, property) {
          if (property === 'start' || property === 'resume')
            return async (...args: Parameters<Runner['resume']>) => {
              step = 'runner-start';
              const result = property === 'start' ? await target.start(args[0]) : await target.resume(...args);
              // The runner has answered: a throw from here on is after the pane is open, not in starting it.
              step = 'pane-open';
              if (result.ok) created.add(result.value.handle);
              return result;
            };
          const value = Reflect.get(target, property);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      step = 'prepare';
      const result = await this.launchAttempt(record, prompt, conversation, tracked, bound, said, fast, prepared);
      step = 'history';
      // A RESUME with no conversation to resume starts a new one just as a missing one does, and is said the same way: a
      // ferret that silently forgot everything (proof run 8, a converted Codex ferret) is the defect this names.
      // (An owed first task opens a NEW conversation on purpose, as the start it is: nothing was forgotten.)
      if (kind === 'resume' && conversation === undefined && turn?.kind !== 'first' && said.neverRan !== true)
        said.conversationUnknown = true;
      if (result.ok && said.conversationNotFound !== undefined)
        // A history that cannot be written never undoes a launch that started (this is inside the launch's cleanup).
        await this.ports
          .history?.(record.id, 'session.conversation_not_found', { conversation: said.conversationNotFound })
          .catch(() => undefined);
      if (result.ok && said.conversationUnknown === true)
        await this.ports
          .history?.(record.id, 'session.conversation_not_found', { unknown: true })
          .catch(() => undefined);
      if (!result.ok) failure = result.error;
      else if (turn === undefined) return result;
      else if (turn.kind === 'revive') {
        step = 'revive';
        return await this.deliverTurn(
          record.id,
          runner,
          said.conversationNotFound !== undefined
            ? { ...turn.turn, instruction: `${CONVERSATION_NOT_FOUND} ${turn.turn.instruction}` }
            : said.conversationUnknown === true
              ? { ...turn.turn, instruction: `${CONVERSATION_UNKNOWN} ${turn.turn.instruction}` }
              : turn.turn,
          carried,
        );
      } else {
        // Today's `deliverFirstTurn`: a start whose task never arrives is an agent sitting at an idle prompt, so a
        // first turn that does not land fails the start (the pane is stopped and the credential revoked below).
        step = 'first-turn';
        const first = await this.deliverFirstTurn(record.id, runner, turn, said);
        if (turn.owed === true) this.ports.owedFirst?.(record.id, first.ok ? 'typed' : 'failed');
        if (!first.ok) failure = first.error;
        else if (turn.afterwards === undefined) return first;
        else {
          // A resume's own message follows the task it was refused ahead of (written only now: a refusal leaves turn 1 alone).
          let after: ReviveTurn | undefined;
          try {
            after = await this.ports.session?.revive?.(record.id, turn.afterwards);
          } catch {
            return failed('failed', AFTER_FIRST_NOT_HANDED);
          }
          return after === undefined ? first : await this.handAfterFirst(record.id, runner, after, carried);
        }
      }
    } catch (cause) {
      // Port errors can contain launch environment values: never return their text to a caller, and never log it. The
      // log line is the step and the error's class, nothing else (a failed launch used to leave no trace at all).
      try {
        this.ports.launchFailed?.(step, cause instanceof Error ? cause.constructor.name : typeof cause);
      } catch {
        // A logger that fails must not change what the launch answers.
      }
      failure = { code: 'failed', reason: 'a launch dependency failed before the ferret could start' };
    }
    if (this.tokens.revoke(record.id, this.ports.now())) {
      try {
        await this.ports.saveTokens(this.tokens.snapshot());
      } catch {
        // Revocation persistence failing must not bypass process cleanup. Deny credential use and rotation
        // until the state can be loaded safely; recovery still records the stopped process below.
        this.tokens.unavailable();
        failure = { code: 'failed', reason: 'the launch failed and its credential revocation could not be saved' };
      }
    }
    for (const handle of created) {
      try {
        // A handle is only ever tracked through a runner, so one is always here; none is a cleanup that cannot run.
        if (runner === undefined) throw new Error('no runner to stop the failed launch with');
        await runner.stop(handle, 'now', record.id);
      } catch {
        // Keep the handle recoverable by stop; a failed cleanup never claims the process stopped.
        await this.write({ ...record, handle }, record.state, 'state');
        return failed('runner_unavailable', 'the failed launch still has a process that could not be stopped');
      }
    }
    return await this.abandon(record, failure.code, failure.reason, said.explained);
  }

  /**
   * Binds the launch folder, or refuses with a sentence. A FENCED launch never binds a folder inside the state home (it
   * holds this machine's credentials). A launch is fenced when this call's origin is an agent, OR the ferret was first
   * started by an agent, OR its birth is missing: a ferret an agent started stays fenced on every relaunch, whoever
   * triggers it (a person, the boot recovery, the Warden, a restart, a move). The origin AND the stored birth are
   * required: there is no caller, and no record, that is not asked who it acts for.
   * Without the port nothing is carried.
   */
  private async bindLaunchFolder(
    folder: string,
    origin: LaunchOrigin,
    birth: FerretBirth | undefined,
  ): Promise<Result<BoundLaunchFolder | undefined, StartFailure>> {
    if (this.ports.bindFolder === undefined) return ok(undefined);
    const bound = await this.ports.bindFolder(folder).catch(() => err('the launch folder could not be checked'));
    if (!bound.ok) return failed('folder', bound.error);
    if (launchIsFenced(origin, birth) && bound.value.insideStateHome)
      return failed(
        'refused',
        origin.kind === 'agent'
          ? "a ferret never starts a session inside this daemon's state home: choose a project folder"
          : birth === undefined
            ? "this ferret's record does not say who first started it, so it is treated as started by another ferret and never launches inside this daemon's state home: move it to a project folder"
            : "this ferret was first started by another ferret, so it never launches inside this daemon's state home, whoever asks: move it to a project folder",
      );
    return ok(bound.value);
  }

  private async prepareLaunch(
    record: FerretRecord,
    prompt: string | undefined,
    conversation: string | undefined,
    decidedFast?: DecidedFast,
    staged = false,
    options?: FerretDetails['options'],
  ): Promise<Result<PreparedLaunch, StartFailure>> {
    this.requireTokens();
    if (await this.isCutOff(record.id))
      return failed('refused', 'the owner cut off this ferret; a confirmed owner resume is required');
    const harness = this.ports.harness(record.harness);
    if (harness === undefined) return failed('harness_unavailable', `${record.harness} is off`);
    const home = await this.home(record, harness);
    if (!home.ok) return home;
    // Every launch (start, resume, restart, revive) passes here: a login Logins said ended is never launched on.
    if (this.loginEnded.isEnded(record.login))
      return failed('login_unavailable', `the login ${record.login} has ended; sign it in again`);
    const login = await this.loginEnvironment(record);
    if (!login.ok) return failed('login_unavailable', login.error);
    const signedIn = await this.loginLaunchEnvironment(record);
    if (!signedIn.ok) return failed('login_unavailable', signedIn.error);
    const credential = await launchCredentials(record, this.ports);
    if (!credential.ok) return failed('login_unavailable', credential.error);
    // Only a resume can meet a conversation another account owns; a start has none, so nothing is read for it.
    const account = conversation === undefined ? undefined : await this.loginAccountOf(record);
    const issued = issueToken(record.id, this.ports.now());
    if (!staged) {
      this.tokens.add(issued.entry);
      await this.ports.saveTokens(this.tokens.snapshot());
    }
    // Pre-allow only this session's named hand-off folders (`handoffFolders` → `--allowedTools=Read(…)`).
    const readable = (await this.ports.session?.readable?.(record.id).catch(() => undefined)) ?? [];
    // The ferret's own compaction choice: its session config (a later edit) over what its start asked.
    const ownCompactAt =
      (await this.ports.session?.compactAt?.(record.id).catch(() => undefined)) ??
      this.registry.detailsOf(record.id)?.options?.compactAt;
    // Resolved ONCE (the record's own, else a converted ferret's persisted start option, else `auto`: `launchMode` owns
    // that default): the harness's question tool, the pane's FY_SESSION_MODE and the derived launch switches all read
    // this one fact, so a record with no mode at all is told `auto` and gets the autonomous layer.
    const mode = launchMode(effectiveMode(record, this.registry.detailsOf(record.id)));
    // Fast mode is what the session is ON (the chip's answer): a live `/fast` after the start wins over the start's own.
    const liveFast = await this.ports.session?.launchFast?.(record.id).catch(() => undefined);
    const base: Omit<LaunchSpec, 'parts'> = {
      ferret: record.id,
      name: record.name,
      role: record.role,
      ...(record.parent === undefined ? {} : { parent: record.parent }),
      ...(record.pack === undefined ? {} : { pack: record.pack as PackId }),
      harness: record.harness,
      ...(record.runtime === undefined ? {} : { runtime: record.runtime }),
      ...(record.login === undefined ? {} : { login: record.login }),
      // Set from the login or machine sign-in only, never by a launch part.
      ...credential.value,
      ...(account === undefined ? {} : { account }),
      ...launchOptions(options ?? this.registry.detailsOf(record.id)?.options, launchFastOf(decidedFast, liveFast)),
      ...(mode === undefined ? {} : { mode }),
      ...(ownCompactAt === undefined ? {} : { compactAt: ownCompactAt }),
      folder: record.folder as FencedPath,
      home: home.value,
      instructions: applicableInstructions(this.ports.instructions(), record),
      ...(prompt === undefined ? {} : { prompt }),
      ...(conversation === undefined ? {} : { harnessConversation: conversation }),
      ...(readable.length === 0 ? {} : { readable }),
    };
    // A `launch.parts` taker receives no sign-in files: only the harness asks the kernel to link them.
    const { credential: _kept, credentialFiles: _keptFiles, ...forTakers } = base;
    const collected = await collectLaunchParts(this.ports.launchParts(), forTakers);
    if (!collected.ok) return collected;
    const spec: LaunchSpec = { ...base, parts: collected.value };
    if (!staged) {
      const home = await prepareLaunchHome(harness, spec);
      if (!home.ok) return home;
    }
    const env = await this.environment(
      record.id,
      mode,
      record.role,
      record.parent,
      issued.token,
      spec.parts,
      login.value,
      signedIn.value,
      harness.subscriptionRefusal,
      harness,
      harness.loginOwnedEnv,
    );
    if (!env.ok)
      return typeof env.error === 'string'
        ? failed('login_unavailable', env.error)
        : failed('refused', env.error.sentence);
    return ok({
      harness,
      spec,
      env: env.value.handle,
      issued,
      ...(env.value.admitted ? { admitted: true as const } : {}),
    });
  }

  private async launchAttempt(
    record: FerretRecord,
    prompt: string | undefined,
    conversation: string | undefined,
    runner: Runner,
    bound: BoundLaunchFolder | undefined,
    said: LaunchSaid = {},
    decidedFast?: DecidedFast,
    prepared?: PreparedLaunch,
  ): Promise<Result<FerretId, StartFailure>> {
    const ready =
      prepared === undefined ? await this.prepareLaunch(record, prompt, conversation, decidedFast) : ok(prepared);
    if (!ready.ok) return ready;
    const { harness, env, issued } = ready.value;
    let spec = ready.value.spec;
    if (prepared !== undefined) {
      if (await this.isCutOff(record.id))
        return failed('refused', 'the owner cut off this ferret; a confirmed owner resume is required');
      this.tokens.add(issued.entry);
      await this.ports.saveTokens(this.tokens.snapshot());
      const home = await prepareLaunchHome(harness, spec);
      if (!home.ok) return home;
    }
    let named = conversation;
    if (said.relocated !== undefined) {
      const unpacked = await unpackRelocated(harness, spec, said.relocated);
      if (!unpacked.ok) return unpacked;
      ({ spec, conversation: named } = unpacked.value);
    }
    // Recheck the launch folder before the harness (remaining chdir window: docs/secrets.md).
    const resumed = await conversationForLaunch(harness, spec, conversation, named, said.requireConversation === true);
    if (!resumed.ok) return resumed;
    const resumable = resumed.value.conversation;
    if (bound !== undefined) {
      const held = await bound.verify().catch(() => err('the launch folder could not be checked again'));
      if (!held.ok) return failed('refused', held.error);
    }
    if (said.relocated?.pending) {
      // Reuse the same verified home/unpack path, but stop before admission or any harness process/turn.
      this.tokens.revoke(record.id, this.ports.now());
      await this.ports.saveTokens(this.tokens.snapshot());
      const cause = { kind: 'stopped' } as const;
      await this.write(
        { ...record, state: 'stopped', cause, stateAt: this.ports.now(), harnessConversation: resumable },
        record.state,
        'state',
      );
      return ok(record.id);
    }
    if (resumed.value.missing !== undefined) said.conversationNotFound = resumed.value.missing;
    // THE ADMISSION IS BOUND TO WHAT RUNS: the harness's program is read AGAIN here, and the Vault judges the secrets it admitted
    // for the earlier one against this one (same limits, same proof), BEFORE the sealed environment is handed to the runner.
    if (ready.value.admitted === true) {
      const changed = await this.ports.vault.stillAdmitted?.(
        env,
        await this.withinDeadline(harnessProgram(harness), ''),
      );
      if (changed !== undefined) return failed('refused', changed);
    }
    // One guard snapshot serves both phases; the innermost conversation lease refuses another live writer's conversation.
    const guards = this.guards();
    const claimed = await beforePane(guards, { record, conversation: resumable });
    if (!claimed.ok) return err(claimed.error);
    // The launch boundary is taken BEFORE the harness starts: a resumed ferret may call a tool the moment it is up, and
    // the Context view counts only calls at or after this instant as this launch's. Stamped after the start, it would
    // place such a call in the previous launch and report a tool this launch used as "never used".
    const launchedAt = this.ports.now();
    let started: Awaited<ReturnType<Harness['start']>>;
    try {
      started =
        resumable === undefined
          ? await harness.start(spec, runner, env)
          : await harness.resume(spec, runner, env, resumable);
    } catch (error) {
      if (error instanceof LaunchRefusal) return failed('failed', error.message);
      throw error;
    }
    if (!started.ok) {
      // A test-mode daemon refused to reach a real harness: the closed code becomes a sentence a test log can act on.
      if (started.error === 'real_harness') return failed('refused', REAL_HARNESS_REFUSED);
      return runnerRefusal(started.error);
    }
    // The pane is open: its conversation moves onto the pane's own pid. FAIL CLOSED: the caller's cleanup stops the
    // pane (keeping its handle, and so this lease, when it cannot) before anything else can write the conversation.
    const held = await paneOpened(guards, {
      record,
      conversation: started.value.harnessConversation ?? resumable,
      pid: started.value.running.pid,
    });
    if (!held.ok) return err(held.error);
    // What this launch RAN ON, kept for the out-of-date check; only once the harness really started.
    // A write that fails leaves no record at all (never the previous launch's), so nothing is compared against it.
    // The launch never WAITS for the harness version (asking the tool can take seconds, and a reboot revives ferrets one at a
    // time): the record is written at once with what the launch knows, and the version is added when the fresh read resolves. A
    // read that fails adds nothing, so a later comparison has no version for this ferret and marks nothing.
    const basis = this.ports.launchBasis;
    if (basis !== undefined) {
      const { model } = spec;
      const known = {
        ...(record.runtime === undefined ? {} : { runtime: record.runtime }),
        ...(record.login === undefined ? {} : { login: record.login }),
        ...(model === undefined ? {} : { model }),
      };
      const epoch = (this.launchEpoch.get(record.id) ?? 0) + 1;
      this.launchEpoch.set(record.id, epoch);
      const written = await basis
        .write(record.id, known)
        .then(() => true)
        .catch(async () => {
          await basis.forget(record.id).catch(() => undefined);
          return false;
        });
      if (written)
        void (this.ports.harnessVersion?.(record.harness, { fresh: true }) ?? Promise.resolve(undefined))
          // A read that fails adds nothing: the record stays as written, without a version.
          .catch(() => undefined)
          .then(async version => {
            if (version === undefined || this.launchEpoch.get(record.id) !== epoch) return;
            // A write that fails leaves no record at all (never the version-less one), so nothing is compared.
            await basis.write(record.id, { harnessVersion: version, ...known }).catch(async () => {
              if (this.launchEpoch.get(record.id) === epoch) await basis.forget(record.id).catch(() => undefined);
            });
          });
    }
    // What it LOADED, as names and sizes: the Context view's fixed load. Never a text, never a configuration value.
    const loaded = this.ports.launchRecord;
    if (loaded !== undefined)
      await (async () => {
        const files = await loaded.files(record.id).catch(() => []);
        await loaded.write(
          record.id,
          launchRecordOf({
            at: launchedAt,
            instructions: spec.instructions,
            parts: spec.parts,
            files,
            prompt: spec.prompt,
          }),
        );
        await loaded
          .rules?.(
            record.id,
            rulesReadOf({ at: launchedAt, instructions: spec.instructions, parts: spec.parts }),
          )
          .catch(() => undefined);
      })().catch(async () => await loaded.forget(record.id).catch(() => undefined));
    // A new conversation in place of a missing one: the old conversation id and the transcript it pointed at are no
    // longer this ferret's, so neither is kept (a later resume would name the missing one again).
    const { harnessConversation: _missing, transcript: _gone, ...unbound } = record;
    // THE ONE PLACE EVERY LAUNCH IS RECORDED: the evidence (when, the login, whether it opened a NEW conversation: a launch with
    // no conversation to resume, or one the harness could not find) rides INSIDE the working record below, the one required
    // write that publishes the launch. There is no second write that could fail alone, so no ferret works on a history that
    // misses its launch.
    const launched = withLaunch(said.conversationNotFound === undefined ? record : unbound, {
      at: launchedAt,
      ...(record.login === undefined ? {} : { login: record.login }),
      fresh: conversation === undefined || said.conversationNotFound !== undefined,
    });
    const working: FerretRecord = {
      ...launched,
      state: 'working',
      handle: started.value.running.handle,
      ...(started.value.harnessConversation === undefined
        ? {}
        : { harnessConversation: started.value.harnessConversation }),
      stateAt: this.ports.now(),
    };
    // The ferret runs either way: words that could not be kept never fail its launch.
    await this.updateDetails(record.id, current => unusedCompactAtDetails(current, spec)).catch(() => undefined);
    await this.write(working, record.state, 'state');
    return ok(record.id);
  }

  /**
   * What a launch asks around its pane, outermost first: the guards features registered, then the built-in conversation
   * lease (innermost, so no other check can refuse while the daemon's pid holds the conversation).
   */
  private guards(): readonly LaunchGuard[] {
    return [...(this.ports.launchSteps?.guards() ?? []), ...this.builtInGuards];
  }

  /**
   * The ferret's private session files and spawn stamp, settled before the harness is asked for anything. The folder
   * is made (or narrowed to `0700`) first, so nothing written for this launch lands in a readable one. Port errors are
   * never quoted: they can sit beside a credential.
   */
  private async sessionStep(
    record: FerretRecord,
    kind: 'start' | 'resume',
    prompt: string | undefined,
    revive: ReviveTurnRequest | undefined,
    attached: readonly OpeningFile[] = [],
    notInWardenTree?: true,
    owesFirst?: LaunchExtras['owesFirst'],
    said: LaunchSaid = {},
  ): Promise<Result<PendingTurn | undefined, StartFailure>> {
    const session = this.ports.session;
    if (session === undefined) return ok(undefined);
    try {
      await session.prepare(record.id);
    } catch {
      return failed('failed', "the ferret's private session folder could not be made private, so it was not started");
    }
    if (kind === 'start') {
      // The opening attachments are on disk before the task that names them (their folder is the ferret's own, `0700`).
      if (attached.length > 0)
        try {
          if (session.attach === undefined) throw new Error('no attachment writer is bound');
          await session.attach(record.id, attached);
        } catch {
          return failed('failed', "this ferret's attachments could not be written, so it was not started");
        }
      // The assigned task is on disk before the stamp, so the session document counts the turn the ferret holds.
      let first: PendingTurn | undefined;
      if (prompt !== undefined && prompt.trim() !== '' && session.assign !== undefined)
        try {
          first = { kind: 'first', prompt, instruction: await session.assign(record.id, prompt) };
        } catch {
          return failed('failed', "this ferret's assigned task could not be written, so it was not started");
        }
      // A start is the one moment the request IS the fact: what was asked for, before any document says otherwise.
      const label = this.registry.detailsOf(record.id)?.options?.label;
      const request: SessionSpawnRequest = {
        id: record.id,
        ...(label === undefined ? {} : { label }),
        ...(record.parent === undefined ? {} : { parent: record.parent }),
        requestedByHuman: record.parent === undefined,
        ...(notInWardenTree === true ? { notInWardenTree: true as const } : {}),
      };
      let forced: string | undefined | void;
      try {
        forced = await session.stamp(request);
      } catch {
        return failed('failed', 'where this ferret came from could not be recorded, so it was not started');
      }
      // The document is the label's authority; a record that cannot take it now takes it at the next resume.
      await this.carryLabel(record.id, forced).catch(() => undefined);
      return ok(first);
    } else {
      // A resume that cannot bring the stamp forward leaves the one on disk exactly as it was (it only ever strengthens).
      await session
        .carry(record.id)
        .then(async label => await this.carryLabel(record.id, label))
        .catch(() => undefined);
      // A start refused before it ever typed its task still owes it: it is the first turn of this launch, not a revive.
      // One that was asked for by name is taken as it was found: the ledger admits it once whatever happened since.
      const owed = typeof owesFirst === 'string' ? await this.firstTaskOwed(record, owesFirst) : owesFirst;
      if (owed === undefined && owesFirst !== undefined && (record.launchCount ?? 0) === 0)
        if ((await session.firstTurnLeft?.(record.id).catch(() => undefined)) !== undefined) said.neverRan = true;
      if (owed !== undefined) {
        const message = revive?.message?.trim();
        return ok({
          kind: 'first',
          prompt: owed.prompt,
          instruction: owed.instruction,
          owed: true,
          ...(revive === undefined || !message ? {} : { afterwards: revive }),
        });
      }
      // The new turn is durable and the old turn's markers are gone BEFORE the relaunch (today's revive): a `done` left
      // by the previous turn would end the new one the moment it started.
      if (revive !== undefined && session.revive !== undefined)
        try {
          // One that never ran has nothing to go on with: without words of the caller's own it is only started.
          const silent = said.neverRan === true && revive.message === undefined;
          const turn = await session.revive(record.id, silent ? { ...revive, message: SAY_NOTHING } : revive);
          return ok(turn === undefined ? undefined : { kind: 'revive', turn });
        } catch {
          return failed('failed', 'a new turn could not be written for this ferret, so it was not relaunched');
        }
    }
    return ok(undefined);
  }

  /**
   * Whether a ferret's first message was never sent, or it is not known whether it was: what its page shows the words for. Asked without
   * doing anything; a doubt about anything else is a no. It says so too when the files of that message are gone.
   */
  async firstMessageKept(ferret: FerretId): Promise<FirstMessageKept> {
    const record = this.registry.get(ferret);
    // While it is handed over it is neither: the page asks again when the ferret moves.
    if (record === undefined || this.handing.has(ferret)) return {};
    return firstMessageKept(await this.unsentFirst(record));
  }

  /** The person threw the unsent first message away: nothing types it any more, and no page shows it. False: there was none to throw away. */
  async dropFirstMessage(ferret: FerretId): Promise<boolean> {
    return await this.serial.run(ferret, async () => {
      const record = this.registry.get(ferret);
      const unsent = record === undefined ? undefined : await this.unsentFirst(record);
      const session = this.ports.session;
      if (unsent === undefined || session?.admitFirstTurn === undefined || session.settleFirstTurn === undefined)
        return false;
      await session.leaveFirstTurn?.(ferret, unsent.prompt);
      await session.admitFirstTurn(ferret, unsent.prompt);
      await session.settleFirstTurn(ferret, unsent.prompt);
      return true;
    });
  }

  /**
   * The ferret's first message when it was never sent (`unclaimed`), or its sending began and was never proved (`unsettled`). Two ways to
   * one: the ferret never ran ({@link firstTaskOwed}'s proof), or a resume went past it and wrote that down (`leaveFirstTurn`).
   */
  private async unsentFirst(record: FerretRecord): Promise<FirstMessage | undefined> {
    const cause = record.cause?.kind;
    if (
      record.state === 'stopped' &&
      record.handle === undefined &&
      (cause === 'start_failed' || cause === 'stopped')
    ) {
      const owed = await this.firstTaskOwed(record, 'refused', () => undefined);
      if (owed !== undefined) return { ...owed, standing: 'unclaimed' };
      // Its start failed after the typing began: the words are shown too, as ones that may have arrived.
      const begun =
        cause === 'start_failed' && (record.launchCount ?? 0) === 0
          ? await this.ports.session?.firstTurnRecovery?.(record.id).catch(() => undefined)
          : undefined;
      if (begun?.standing === 'unsettled') return { ...begun, standing: 'unsettled' };
    }
    const left = await this.ports.session?.firstTurnLeft?.(record.id).catch(() => undefined);
    return left?.standing === 'unclaimed' || left?.standing === 'unsettled' ? left : undefined;
  }

  /** {@link handFirstMessage} for a ferret that runs; the caller holds its queue. */
  private async handUnsentFirst(record: FerretRecord, unsent: FirstMessage): Promise<Result<FerretId, StartFailure>> {
    const ferret = record.id;
    const session = this.ports.session;
    const runner = this.ports.runner(ferret);
    const handle = record.handle as RunnerHandle | undefined;
    const { admitFirstTurn, settleFirstTurn } = session ?? {};
    const reachable = runner !== undefined && handle !== undefined && record.state !== 'starting';
    if (!reachable || admitFirstTurn === undefined || settleFirstTurn === undefined)
      return failed('refused', FIRST_NOT_NOW);
    this.handing.add(ferret);
    try {
      const fate = await handFirstMessage({
        runner,
        handle,
        ferret,
        text: unsent.instruction,
        busy: record.state === 'working',
        stopFirst: this.stopFirst,
        stands: () => this.registry.get(ferret)?.handle === handle,
        pause: ms => this.pause(ms),
        admit: async () => await admitFirstTurn.call(session, ferret, unsent.prompt),
        settle: async () => await settleFirstTurn.call(session, ferret, unsent.prompt),
      });
      if (fate === 'sent') return ok(ferret);
      if (fate === 'unsure') return failed('failed', FIRST_UNSURE);
      return failed('refused', fate === 'gone' ? NO_FIRST_MESSAGE : FIRST_NOT_NOW);
    } finally {
      this.handing.delete(ferret);
    }
  }

  /**
   * The assigned task a refused start never typed, or `undefined` (a doubt types nothing). POSITIVE proof only: no launch
   * ever opened a pane for this record (`launchCount` none, no launch kept, no conversation), and the effect ledger says the
   * task is `unclaimed` with turn 1 — written by no author — the only turn there is. A task that BEGAN is never typed again.
   */
  private async firstTaskOwed(
    record: FerretRecord,
    left: 'refused' | 'stopped',
    say: (outcome: OwedFirstTask) => void = outcome => this.ports.owedFirst?.(record.id, outcome),
  ): Promise<{ readonly prompt: string; readonly instruction: string } | undefined> {
    const recovery = this.ports.session?.firstTurnRecovery;
    if (recovery === undefined) return undefined;
    // A record with no launch evidence is not yet one that never ran (a build before the evidence has none either): the ledger
    // must ALSO say the task was never begun, and a record that names a conversation is one that ran.
    if (
      (record.launchCount ?? 0) !== 0 ||
      (record.launches?.length ?? 0) !== 0 ||
      record.harnessConversation !== undefined
    ) {
      // A refused fork, or a refused start that names a conversation, is not a start that never ran: said once, closed.
      if (left === 'refused') say('ran-before');
      return undefined;
    }
    try {
      const found = await recovery.call(this.ports.session, record.id);
      if (found === undefined) return undefined;
      if (found.standing === 'settled') return undefined;
      if (found.standing !== 'unclaimed') {
        say('begun');
        return undefined;
      }
      // Stopped by hand before it ever ran, or resumed by a person whose page shows the words: it is left, and that is written down before
      // the launch, so the page still shows them while the ferret runs and nothing types them by itself.
      if (left === 'stopped') {
        await this.ports.session?.leaveFirstTurn?.(record.id, found.prompt);
        say('stopped-by-hand');
        return undefined;
      }
      return { prompt: found.prompt, instruction: found.instruction };
    } catch {
      say('doubt');
      return undefined;
    }
  }

  /**
   * A resume's own message AFTER the first task: the ferret is now busy with that task, so the message goes the way a send
   * to a busy pane goes (the runner's own queue), never through `deliver`, which refuses a busy pane and holds this
   * ferret's lane while it waits. `held` and `left` are handed over; `typed` is still in the input box (never typed again,
   * said so); only a pane that was not ready, or a runner with no queue, tries `deliver`. The ferret runs whatever this
   * says, so a failure never says it was not relaunched.
   */
  private async handAfterFirst(
    ferret: FerretId,
    runner: Runner,
    turn: ReviveTurn,
    carried: ResumeOptions['onCarried'],
  ): Promise<Result<FerretId, StartFailure>> {
    const handle = this.registry.get(ferret)?.handle as RunnerHandle | undefined;
    if (handle === undefined || this.stopFirst.stopping(ferret)) return failed('failed', AFTER_FIRST_NOT_HANDED);
    const told = () => tellCarried(carried, { text: turn.instruction, turn: turn.turn, file: turn.file });
    // The line may lie in the box: whoever carries the message watches for exactly it, and nobody is to send it again blindly.
    const left = () => {
      told();
      return failed('failed', AFTER_FIRST_TYPED);
    };
    const said = (error: unknown) => (mayHaveTyped(error) ? left() : failed('failed', AFTER_FIRST_NOT_HANDED));
    if (runner.queue !== undefined) {
      try {
        const outcome = await runner.queue(handle, turn.instruction, ferret);
        if (outcome === 'typed') return left();
        told();
        return ok(ferret);
      } catch (error) {
        if (runnerDeliveryFailure(error)?.kind !== 'not_ready') return said(error);
      }
    }
    try {
      await typePointer(
        this.stopFirst.over(runner, ferret),
        handle,
        { text: turn.instruction },
        () => this.registry.get(ferret)?.handle === handle,
        ms => this.pause(ms),
        ferret,
      );
    } catch (error) {
      return said(error);
    }
    told();
    return ok(ferret);
  }

  /**
   * Types the revive's pointer into the new pane (today's revive delivers after the relaunch). Through the runner's own
   * `deliver`, which acts on the pane for each write itself, so it is NOT wrapped in a second act. The turn was counted
   * before the relaunch (today's order). A pane that was not ready for it is probed again and the pointer typed again,
   * a bounded number of times ({@link typePointer}, today's revive); one that never takes it leaves the ferret running with
   * its turn counted and its document on disk, and the next revive takes the next number. The failure is said, never quoted.
   */
  /**
   * PROVED ended: asked by the ferret's name, its pane is gone or holds only a dead program. NOT the runner's own word `exited`: a
   * wrapper that is still in its shell is called "no longer live" by a pane guard too, and a good login must never be struck off for
   * a shell that is slow. Not known is no.
   */
  private async programEnded(runner: Runner, ferret: FerretId): Promise<boolean> {
    return (await runner.paneOf?.(ferret).catch(() => undefined)) === 'gone';
  }

  private async deliverTurn(
    ferret: FerretId,
    runner: Runner,
    turn: ReviveTurn,
    carried: ResumeOptions['onCarried'],
  ): Promise<Result<FerretId, StartFailure>> {
    const handle = this.registry.get(ferret)?.handle as RunnerHandle | undefined;
    try {
      if (handle === undefined) throw new Error('no pane');
      await typePointer(
        this.stopFirst.over(runner, ferret),
        handle,
        // The pane was opened for this very turn and may still be drawing its first screen, as at a first start.
        { text: turn.instruction, starting: true },
        () => this.registry.get(ferret)?.handle === handle,
        ms => this.pause(ms),
        ferret,
      );
      tellCarried(carried, { text: turn.instruction, turn: turn.turn, file: turn.file });
    } catch (error) {
      this.ports.untyped?.(untypedStart(ferret, error).fields);
      // Perhaps typed, and still in the box with no Enter: whoever carries the message watches for exactly this line.
      if (handle !== undefined && mayHaveTyped(error))
        tellCarried(carried, { text: turn.instruction, turn: turn.turn, file: turn.file });
      if (error instanceof CalledOffByStop) return failed('failed', STOPPED_BEFORE_TYPED);
      // Whether its new program ENDED, asked anew here whatever the runner's own word was (a Claude that ends after 3 s is reported
      // as 'busy' at the last try). A person's Stop in these seconds also leaves no pane and is no end at its start.
      this.endedAtStartOf.delete(ferret);
      // Only while the record still holds the SAME pane it typed into: another is somebody else's start, and says nothing of this one.
      if (
        !this.stopFirst.stopping(ferret) &&
        this.registry.get(ferret)?.handle === handle &&
        (await this.programEnded(runner, ferret)) &&
        !this.stopFirst.stopping(ferret)
      )
        this.endedAtStartOf.add(ferret);
      return failed(
        'failed',
        'the ferret was relaunched, but its new turn could not be typed into its pane; stop and resume it to hand it a turn again',
      );
    }
    return ok(ferret);
  }

  /**
   * After a daemon restart: a ferret recorded `working` whose first task the effect ledger NEVER began (the daemon died between
   * the `working` write and the typing) is at an idle prompt with its task file written and no pointer typed, and nothing
   * else would type it. The pointer is typed ONCE through the same admission as a start (so a second pass, or a race with a
   * send, types nothing twice), only while the record is recent (the crash window is the harness start-up; an old ferret
   * with no ledger record is not one that lost its task), only the ferret's FIRST launch of a NEW conversation (never a resume,
   * revive or fork) and the ledger says `unclaimed`. A first turn that BEGAN but never
   * settled may have been typed: it is never typed again. Runs inside the ferret's own lifecycle section (the caller holds it).
   * Answers what it did, for the log.
   */
  async recoverFirstTurn(
    ferret: FerretId,
    runner: Runner,
    stopping: () => boolean = () => false,
  ): Promise<FirstTaskRecovery> {
    const record = this.registry.get(ferret);
    const recovery = this.ports.session?.firstTurnRecovery;
    // `working` or `idle`: the turn watch (first tick 2 s after it arms) may have read the prompt-idle pane as `idle` before this
    // ran; a first task that never began is lost all the same, and the ledger below is what proves it never began.
    if (record === undefined || (record.state !== 'working' && record.state !== 'idle')) return 'not-running';
    if (record.handle === undefined) return 'no-pane';
    if (recovery === undefined) return 'unavailable';
    // Positive proof that this record is the ONE launch that opened a NEW conversation for this task: a resume or revive
    // is a later launch (its task was a numbered turn of its own), a fork continues a conversation that already ran its
    // inherited turn one. Neither may be handed a first task by inference.
    if (record.launchCount !== 1 || record.launches?.[0]?.fresh !== true) return 'not-first';
    let found: Awaited<ReturnType<typeof recovery>>;
    try {
      // A first task that a resume left unsent was not lost: only its page sends it.
      if ((await this.ports.session?.firstTurnLeft?.(ferret)) !== undefined) return 'not-first';
      found = await recovery.call(this.ports.session, ferret);
    } catch {
      // A read that threw: said. (A ferret that simply has no first task of its own to recover answers nothing below.)
      return 'unreadable';
    }
    if (found === undefined) return 'no-task';
    if (found.standing === 'settled') return 'settled';
    if (found.standing !== 'unclaimed') return 'begun';
    // From the LAUNCH, not from the last state change: a ferret that worked for hours and only just went idle has a fresh
    // `stateAt` and an old launch, and it is not one that lost its task.
    const since = Date.parse(record.launches?.[0]?.at ?? '');
    if (!Number.isFinite(since) || Date.parse(this.ports.now()) - since > FIRST_TURN_RECOVERY_WINDOW_MS)
      return 'too-old';
    // Asked again at the write boundary (after the pane's readiness wait, right before the ledger admits): a send that landed
    // meanwhile, or provenance that cannot be read now, refuses the typing and leaves the ledger untouched.
    // A daemon that is stopping never starts the typing: a stop between the ledger's admission and the settle would leave the
    // first task begun and never typed, and nothing types a begun one again.
    // A stop is looked for before the re-look AND after it (the look is an await), and said as seen: `stopping` is only claimed
    // for a refusal made here, before the write boundary, never for a failure that came after the ledger began.
    let stopSeen = false;
    const stillUntouched = async (): Promise<boolean> => {
      if (stopping()) {
        stopSeen = true;
        return false;
      }
      const look = await recovery.call(this.ports.session, ferret).catch(() => undefined);
      if (stopping()) {
        stopSeen = true;
        return false;
      }
      return look?.standing === 'unclaimed';
    };
    const typed = await this.deliverFirstTurn(
      ferret,
      runner,
      { kind: 'first', prompt: found.prompt, instruction: found.instruction },
      {},
      stillUntouched,
    );
    if (typed.ok) return 'typed';
    return stopSeen ? 'stopping' : 'failed';
  }

  /**
   * Today's `deliverFirstTurn`: the start's pointer to its assigned task is typed into the new pane, for EVERY
   * harness (today put no prompt on any harness's argv), through the runner's own `deliver` (not wrapped in a second
   * act). The effect ledger admits the write at the runner's last step before its first composer write: `perform`
   * types it and is then settled; a `settled` replay aborts before any key and is a success; `conflict` and
   * `unsettled` refuse. Any other failure fails the start, with the harness's own explanation when it has one
   * ({@link startExplained}). A typed first turn is then waited on until the harness has started ({@link settleStartup}).
   * Nothing a port or the pane says is quoted.
   */
  private async deliverFirstTurn(
    ferret: FerretId,
    runner: Runner,
    turn: Extract<PendingTurn, { kind: 'first' }>,
    said: LaunchSaid,
    stillFirst?: () => Promise<boolean>,
  ): Promise<Result<FerretId, StartFailure>> {
    const session = this.ports.session;
    const admit = session?.admitFirstTurn;
    const handle = this.registry.get(ferret)?.handle as RunnerHandle | undefined;
    const notTyped = failed('failed', untypedStart(ferret).sentence);
    if (session === undefined || admit === undefined || session.settleFirstTurn === undefined)
      return failed('failed', "the ferret's first turn has no durable effect record, so it was not started");
    if (handle === undefined) return notTyped;
    let admission: SessionEffectAdmission | undefined;
    try {
      // A stop calls it off as any message: its words stay, and the page shows them (`firstMessageKept`).
      await this.stopFirst.deliver(
        runner,
        handle,
        {
          text: turn.instruction,
          starting: true,
          beforeWrite: async () => {
            // A recovery re-proves its premise here, the last step before the ledger admits: nothing else reaches this ferret.
            if (stillFirst !== undefined && !(await stillFirst())) throw new FirstTurnNotPerformed();
            admission = await admit(ferret, turn.prompt);
            // `settled` aborts this delivery at the exact pre-write boundary: a replay, never a second typing.
            if (admission !== 'perform') throw new FirstTurnNotPerformed();
          },
        },
        ferret,
      );
      // A runner that typed without asking first has typed a turn no ledger admitted: refused, never counted.
      if (admission !== 'perform') return notTyped;
      await session.settleFirstTurn(ferret, turn.prompt);
    } catch (error) {
      // Any admission but `perform` threw from `beforeWrite`, so the runner typed no key (it is read from the
      // admission, not the error, which a runner may wrap).
      if (admission === 'settled') return ok(ferret);
      if (admission !== undefined && admission !== 'perform')
        return failed(
          'failed',
          admission === 'conflict'
            ? "the ferret's first-turn record is held for a different task, so it was not started"
            : "the ferret's first turn began but never settled; it was not typed again, so the ferret was not started",
        );
      if (error instanceof CalledOffByStop) return failed('failed', FIRST_CALLED_OFF);
      const untyped = untypedStart(ferret, error, await this.startExplained(ferret, runner, handle, said));
      this.ports.untyped?.(untyped.fields);
      return failed('failed', untyped.sentence);
    }
    return await this.settleStartup(ferret, runner, handle, said);
  }

  /**
   * Today's `settleStartup`: waits, boundedly, for the harness to finish its own startup once its first turn is in.
   *
   * Delivery is not startup — Codex parks a first turn until its account check answers — so a pane that dies in that
   * window fails THIS start (its pane stopped and its credential revoked by the launch's cleanup) with the harness's
   * own explanation when it has one, rather than reporting a working ferret whose task never ran. A wait that runs out
   * its bound is not a failure. The first turn stays settled, as today: a replay still types nothing. A parked Codex
   * never ran it, and reviving would resume a conversation that was never given its assignment; a pane that died
   * before any park was seen may have run it, so that is not claimed. Nothing the runner or the pane says is quoted.
   */
  private async settleStartup(
    ferret: FerretId,
    runner: Runner,
    handle: RunnerHandle,
    said: LaunchSaid,
  ): Promise<Result<FerretId, StartFailure>> {
    if (runner.settled === undefined) return ok(ferret);
    try {
      await runner.settled(handle, ferret);
    } catch (error) {
      const ran = diedParked(error) ? FIRST_TURN_NEVER_RAN : FIRST_TURN_MAYBE_RAN;
      const why = (await this.startExplained(ferret, runner, handle, said)) ?? STARTUP_EXITED;
      return failed('failed', `${why}${ran}`);
    }
    return ok(ferret);
  }

  /**
   * The harness's own sentence for a start that failed at its first turn (today's `RuntimeSupervisedLauncher`), read
   * off what the pane last showed; `undefined` when the harness has none, cannot be asked or does not recognise the
   * screen. The screen goes to the harness only and is dropped here: only the harness's fixed sentence is kept, and
   * it is also put on `said` (when it fits the cause) so the stopped record can say it.
   */
  private async startExplained(
    ferret: FerretId,
    runner: Runner,
    handle: RunnerHandle,
    said: LaunchSaid,
  ): Promise<string | undefined> {
    const key = this.registry.get(ferret)?.harness;
    const harness = key === undefined ? undefined : this.ports.harness(key);
    if (harness?.startFailure === undefined || runner.lastScreen === undefined) return undefined;
    try {
      const sentence = harness.startFailure(await runner.lastScreen(handle, ferret));
      if (typeof sentence !== 'string' || sentence === '') return undefined;
      if (sentence.length <= START_EXPLAINED_MAX) said.explained = sentence;
      return sentence;
    } catch {
      return undefined;
    }
  }

  /**
   * The ferret's home, as its harness names it (`Harness.homeFor`): Ferrets never builds a home path. Refused, before
   * any token is issued or file written, when the harness throws, answers a path that is not canonical and absolute
   * (relative, NUL, `/` itself, a trailing or doubled `/`, a `.` or `..` segment), or answers a home another harness
   * names for this ferret or this harness names for another ferret (equal, or one inside the other) — a shared home
   * would let one ferret read or rewrite another's sign-in and transcript. The overlap test compares spellings (ASCII
   * lowercase forms, so a case-insensitive filesystem cannot make two homes one), so only a canonical answer can be
   * judged by it; anything else — this ferret's own, or another harness's or ferret's — is refused rather than
   * normalized (no path building). The first ferret on a harness is also checked against that harness's answer for a
   * fixed id that is never minted, so a harness cannot name its whole agent-homes folder as one ferret's home.
   */
  private async home(record: FerretRecord, harness: Harness): Promise<Result<FencedPath, StartFailure>> {
    const unnamed = `the ${record.harness} harness did not name a home of its own for this ferret, so it was not started`;
    const home = await harness.homeFor(record.id).catch(() => undefined);
    if (!canonicalHome(home)) return failed('harness_unavailable', unnamed);
    const mine = home.toLowerCase();
    /** Another answer that cannot be judged (it threw, or is not canonical) counts as an overlap: fail closed. */
    const overlaps = (other: unknown): boolean => {
      if (!canonicalHome(other)) return true;
      const theirs = other.toLowerCase();
      return theirs === mine || theirs.startsWith(`${mine}/`) || mine.startsWith(`${theirs}/`);
    };
    /** A harness this daemon does not have cannot name a home here, so it is skipped; any other answer is judged. */
    const clashes = async (key: HarnessKey, ferret: FerretId): Promise<boolean> => {
      const other = this.ports.harness(key);
      if (other === undefined) return false;
      return overlaps(await other.homeFor(ferret).catch(() => undefined));
    };
    for (const key of this.ports.harnessKeys())
      if (key !== record.harness && (await clashes(key, record.id)))
        return failed(
          'refused',
          `the ${record.harness} harness named a home that the ${key} harness also names for this ferret, or the ${key} harness gave no usable home for it, so it was not started`,
        );
    let companion = false;
    for (const other of this.registry.list()) {
      if (other.id === record.id) continue;
      if (other.harness === record.harness) companion = true;
      if (await clashes(other.harness, other.id))
        return failed(
          'refused',
          `the ${record.harness} harness named a home that ferret ${other.id} also has, or its harness gave no usable home for it, so it was not started`,
        );
    }
    if (!companion && record.id !== PROBE_FERRET && (await clashes(record.harness, PROBE_FERRET)))
      return failed(
        'refused',
        `the ${record.harness} harness named a home that holds the homes of other ferrets, so it was not started`,
      );
    return ok(home);
  }

  /**
   * Whether the runner says it cannot start a ferret now: its sentence, or `undefined` for "go on". A runner with no such method,
   * one that rejects and one that takes longer than {@link RUNNER_UNAVAILABLE_DEADLINE_MS} are all "go on": this check must never
   * stop a computer that works. Never cached here, so a program installed a minute later is seen by the next start.
   */
  private async runnerCannot(runner: Runner | undefined): Promise<string | undefined> {
    const ask = runner?.unavailable;
    if (runner === undefined || ask === undefined) return undefined;
    // Never throws: a rejection is caught here, and the deadline answers `undefined` when it passes.
    const said = await this.withinDeadline(
      (async () => await ask.call(runner))().catch(() => undefined),
      undefined,
      RUNNER_UNAVAILABLE_DEADLINE_MS,
    );
    return typeof said === 'string' && said !== '' ? said : undefined;
  }

  /** Waits `ms` on the kernel clock; resolves at once where no clock is bound (a unit fixture). */
  private pause(ms: number): Promise<void> {
    const after = this.ports.after;
    return after === undefined ? Promise.resolve() : new Promise(resolve => void after(ms, resolve));
  }

  /**
   * `answer`, or `late` when it has not settled within {@link RUNTIME_START_DEADLINE_MS}. A late answer is dropped (the
   * caller has already refused, so nothing launches on it) and the wait ends, so a serial queue held across it is released.
   */
  async withinDeadline<T>(answer: Promise<T>, late: T, ms = RUNTIME_START_DEADLINE_MS): Promise<T> {
    const after = this.ports.after;
    if (after === undefined) return await answer;
    let cancel: () => void = () => {};
    const expired = new Promise<T>(resolve => {
      cancel = after(ms, () => {
        resolve(late);
      });
    });
    try {
      return await Promise.race([answer, expired]);
    } finally {
      cancel();
    }
  }
  /**
   * The sentence `fy new --auto` shows BEFORE it starts anything: read only, from the same reading the start chooses from.
   * No provider, Packs off, late or throwing is one plain line and the start still goes on to refuse for itself.
   */
  async previewAuto(input: StartChooseInput): Promise<StartPreview> {
    const unknown: StartPreview = { ready: true, sentence: AUTO_NO_PREVIEW, unknown: true };
    const ask = this.ports.previewStart;
    if (ask === undefined) return unknown;
    return await this.withinDeadline(
      ask(input).catch(() => unknown),
      unknown,
    );
  }

  /**
   * A start that asked Ferretry to choose (`options.auto`, no runtime) takes the runtime, model and effort the chooser
   * names, BY NAME and before anything else is read: from here on it is exactly the start the caller would have typed, so
   * admission, limits, budgets, the model check and the queue all judge the chosen values like named ones, and a start that
   * waits in the line keeps the choice. The caller's own model and effort are never overridden. Nothing chosen (no
   * provider, Packs off, late, throwing, or an empty answer) refuses in one sentence and NEVER falls back to the default.
   */
  private async chooseFor(
    request: StartRequest,
  ): Promise<Result<readonly { request: StartRequest; why?: string }[], StartFailure>> {
    if (request.options?.auto !== true) return ok([{ request }]);
    if (request.runtime !== undefined || request.login !== undefined) return failed('refused', AUTO_NAMES_NOTHING);
    const ask = this.ports.chooseStart;
    if (ask === undefined) return failed('refused', AUTO_NO_CHOOSER);
    const options = request.options;
    const answer = await this.withinDeadline(
      ask({
        by: request.by,
        ...(request.parent === undefined ? {} : { parent: request.parent }),
        ...(options.model === undefined ? {} : { model: options.model }),
        ...(request.harness === undefined ? {} : { harness: request.harness }),
        ...(options.effort === undefined ? {} : { effort: options.effort }),
      }).catch((): StartChoice => ({ ok: false, sentence: AUTO_NO_CHOOSER })),
      { ok: false, sentence: AUTO_NO_CHOOSER } as StartChoice,
    );
    if (!answer.ok) return failed('refused', answer.sentence);
    const { auto: _auto, ...rest } = options;
    return ok(
      [answer, ...(answer.alternatives ?? [])].map(pick => ({
        request: {
          ...request,
          runtime: pick.runtime,
          options: {
            ...rest,
            model: pick.model,
            ...(options.effort === undefined && pick.effort === undefined
              ? {}
              : { effort: options.effort ?? pick.effort }),
          },
        },
        why: pick.why,
      })),
    );
  }

  /**
   * What a start would run on, read and not started: for a start that waits for the owner's yes. A runtime the caller named stays. Where Ferretry
   * chooses, the model, effort and harness it chose are held in the request and the choice of the LOGIN is left open, so a press that comes when
   * that login is full still starts the same thing on another one.
   */
  async settleStart(request: StartRequest): Promise<Result<SettledStart, StartFailure>> {
    const anchor = this.ports.folder(request.folder);
    if (!anchor.ok) return failed('folder', anchor.error);
    const picks = await this.chooseFor(request);
    if (!picks.ok) return picks;
    let last: StartFailure = { code: 'refused', reason: AUTO_NO_CHOOSER };
    for (const { request: pick } of picks.value) {
      const mode = launchMode(pick.options?.mode);
      const account = await this.resolveRuntime(
        pick.runtime,
        { harness: pick.harness, login: pick.login },
        undefined,
        mode,
      );
      if (!account.ok) {
        last = account.error;
        continue;
      }
      const runtime = account.value?.runtime ?? pick.runtime;
      const unserved = await this.ports.modelRefusal?.(runtime, pick.options?.model);
      if (unserved !== undefined) {
        last = { code: 'unservable_model', reason: unserved };
        continue;
      }
      // The owner reads which model it is, also where nobody named one.
      const model =
        pick.options?.model ??
        account.value?.model ??
        (runtime === undefined ? undefined : await this.ports.defaultModel?.(runtime));
      const open = request.options?.auto === true;
      const harness = account.value?.harness ?? pick.harness;
      const login = account.value?.login ?? pick.login;
      const effort = pick.options?.effort;
      const asksFirst = this.ports
        .harness(harness ?? defaultHarnessKey(this.ports.harnessKeys()) ?? ('' as HarnessKey))
        ?.asksFirst?.();
      return ok({
        request: open
          ? {
              ...request,
              ...(harness === undefined ? {} : { harness }),
              options: {
                ...request.options,
                ...(model === undefined ? {} : { model }),
                ...(effort === undefined ? {} : { effort }),
              },
            }
          : request,
        ...(pick.runtime === undefined ? {} : { runtime: pick.runtime }),
        ...(login === undefined ? {} : { login }),
        ...(model === undefined ? {} : { model }),
        ...(effort === undefined ? {} : { effort }),
        ...(asksFirst === undefined ? {} : { asksFirst }),
        open,
      });
    }
    return err(last);
  }

  /** The default runtime when this start chose nothing (no runtime, login or harness), else none; a failed lookup refuses. */
  private async defaultRuntimeFor(request: StartRequest): Promise<Result<string | undefined, StartFailure>> {
    if (request.runtime !== undefined || request.login !== undefined || request.harness !== undefined)
      return ok(undefined);
    if (this.ports.defaultRuntime === undefined) return ok(undefined);
    const lookup = this.ports.defaultRuntime().then(
      name => ok(name),
      () => failed('refused', 'the machine’s default runtime could not be looked up, so the ferret was not started'),
    );
    return await this.withinDeadline(
      lookup,
      failed('refused', 'the machine’s default runtime could not be looked up in time; try again'),
    );
  }

  /**
   * The ONE resolution of a runtime into the harness and login a launch spends, used by a start AND by every relaunch of a
   * stored record (resume, restart, automatic resume, a move's target). The runtime IS the account (v4 parity): it names
   * its harness and its login, and Runtimes answers (via `ports.runtimeStart`). `undefined` when no runtime is named, or
   * in a unit fixture with no Runtimes bound: the caller's own fields stand.
   *
   * What the caller asked for may only agree with the runtime: a harness that is not the runtime's, or an explicit login
   * that is not the runtime's login, is refused in one plain sentence (a disabled or other login can never be spent
   * through a runtime). A runtime that cannot serve (unknown, off, login missing or needing sign-in, no provider) is a
   * plain refusal too, never a signed-out launch.
   */
  private async resolveRuntime(
    runtime: string | undefined,
    asked: {
      readonly harness?: HarnessKey | undefined;
      readonly login?: string | undefined;
      /** The name comes from a record, not from a person. */
      readonly relaunch?: true;
      /**
       * For a `--auto` start: set to `true` when the refusal is NOT Runtimes' own plain answer about the runtime (a thrown or
       * late check, a harness or login the caller named, the auto-launch check, an unreadable account), so the start ends there
       * and never goes on to the next named model.
       */
      readonly ended?: { value: boolean };
    },
    stored?: string,
    mode?: 'auto' | 'interactive',
  ): Promise<Result<RuntimeAccount | undefined, StartFailure>> {
    if (runtime === undefined) {
      // No runtime: the login the caller named (or the one the stored record holds) is spent as it is, but it is the SAME
      // check of whether it may be spent at all, so a login switched off or over its budget is refused on this path too.
      const direct = asked.login ?? stored;
      if (direct !== undefined && this.ports.loginStart !== undefined) {
        const spendable = await this.withinDeadline(
          this.ports.loginStart(direct, asked.harness ?? defaultHarnessKey(this.ports.harnessKeys())).catch(
            (): LoginStartResolution => ({
              ok: false,
              sentence: `login ${direct} could not be checked, so the ferret was not started`,
            }),
          ),
          { ok: false, sentence: `could not check login ${direct} in time; try again` },
        );
        if (!spendable.ok) return failed('refused', spendable.sentence);
      }
      return ok(undefined);
    }
    if (this.ports.runtimeStart === undefined) return ok(undefined);
    const unchecked: RuntimeStartResolution = {
      ok: false,
      sentence: `runtime ${runtime} could not be checked, so the ferret was not started`,
    };
    const late: RuntimeStartResolution = {
      ok: false,
      sentence: `could not check runtime ${runtime} in time; try again`,
    };
    const answer = await this.withinDeadline(
      this.ports.runtimeStart(runtime, asked.harness, mode).catch(() => unchecked),
      late,
    );
    if ((answer === unchecked || answer === late) && asked.ended) asked.ended.value = true;
    if (!answer.ok) return failed('refused', answer.sentence);
    if (asked.ended) asked.ended.value = true;
    // A record holds the stored name. Found by a name somebody GAVE, that runtime is another one that is only called the same now.
    if (asked.relaunch === true && answer.runtime !== undefined)
      return failed('refused', `there is no runtime ${runtime} on this machine any more; pick a runtime to continue`);
    if (asked.harness !== undefined && asked.harness !== answer.harness)
      return failed(
        'refused',
        `runtime ${runtime} runs the ${answer.harness} harness, not ${asked.harness}, so the ferret was not started`,
      );
    if (asked.login !== undefined && asked.login !== answer.login)
      return failed(
        'refused',
        `runtime ${runtime} signs in with its own login, not ${asked.login}, so the ferret was not started`,
      );
    if (mode === 'auto') {
      try {
        const refusal = await this.withinDeadline(
          this.ports.harness(answer.harness)?.autoLaunchRefusal?.() ?? Promise.resolve(undefined),
          'the harness auto launch could not be checked in time',
        );
        if (refusal !== undefined) return failed('refused', refusal);
      } catch {
        return failed('refused', 'the harness auto launch could not be checked, so the ferret was not started');
      }
    }
    return accountOf(answer, stored, reason => failed('refused', reason));
  }

  /** The ferret's login's environment for its harness, minus the names a login may never set. Empty with no login. */
  private async loginEnvironment(record: FerretRecord): Promise<Result<Readonly<Record<string, string>>, string>> {
    if (record.login === undefined || this.ports.loginEnv === undefined) return ok({});
    const found = await this.ports
      .loginEnv(record.login, record.harness)
      .catch(() => err(`the login ${record.login} could not be read, so the ferret was not started`));
    if (!found.ok) return found;
    return ok(Object.fromEntries(Object.entries(found.value).filter(([name]) => loginEnvAllowed(name))));
  }

  /** What Ferretry sets so the ferret is signed in on its login (the Claude store variable), minus the reserved names. */
  private async loginLaunchEnvironment(
    record: FerretRecord,
  ): Promise<Result<Readonly<Record<string, string>>, string>> {
    if (record.login === undefined || this.ports.loginLaunchEnv === undefined) return ok({});
    const found = await this.ports
      .loginLaunchEnv(record.login, record.harness)
      .catch(() => err(`the login ${record.login} could not be read, so the ferret was not started`));
    if (!found.ok) return found;
    return ok(Object.fromEntries(Object.entries(found.value).filter(([name]) => loginEnvAllowed(name))));
  }

  private async environment(
    ferret: FerretId,
    mode: FerretRecord['mode'],
    role: FerretRecord['role'],
    parent: FerretRecord['parent'],
    token: string,
    parts: readonly LaunchPart[],
    login: Readonly<Record<string, string>>,
    signedIn: Readonly<Record<string, string>>,
    subscriptionRefusal: string | undefined,
    harness: Pick<Harness, 'discover'>,
    loginOwnedEnv?: (name: string) => boolean,
  ): Promise<
    Result<
      { readonly handle: ChildEnvironment; readonly admitted: boolean },
      string | { readonly kind: 'subscription_login' | 'secret_limited'; readonly sentence: string }
    >
  > {
    const env: Record<string, string> = { ...login, ...modeSwitchDefaults(mode) };
    for (const part of parts) {
      if (part.kind !== 'env' && part.kind !== 'shell') continue;
      // A shell's `PATH` goes in FRONT of the pane's, never in its place: its tools win, and `fy` (the daemon's own
      // folders) stays found behind them. A shell that sets none leaves the pane's as it was.
      // An `env` part that comes after a shell and sets `PATH` still replaces it whole.
      const set = partEnvironment(part);
      const own = part.kind === 'shell' ? set['PATH'] : undefined;
      const had = env['PATH'];
      Object.assign(env, set);
      if (own !== undefined && own !== '')
        env['PATH'] = pathBehindShell(own, had === undefined || had === '' ? this.ports.daemonPath?.() : had);
    }
    // What a plugin gives THIS pane (the Git account's ssh-agent and git settings): judged by name, refused naming the plugin.
    // A `pathPrepend` goes in front of the PATH this pane ALREADY has (a login's, or a shell part's: the devshell's tools), and only
    // when it has none, in front of the daemon's own.
    const contributed = paneEnvironment(parts, () => {
      const own = env['PATH'];
      return own === undefined || own === '' ? this.ports.daemonPath?.() : own;
    });
    if (!contributed.ok) return err(contributed.error);
    Object.assign(env, behindGitSettings(env, contributed.value));
    // Mode comes from the record, after parts. Clear any part's value before applying the wrapper's auto-only switch.
    delete env['FY_SESSION_MODE'];
    Object.assign(env, sessionModeSwitch(mode));
    Object.assign(env, subFerretSwitch(role, parent));
    // Parts cannot move the sign-in store. The kernel inherits only PATH and HOME.
    Object.assign(env, signedIn);
    env[FERRET_ID_VARIABLE] = ferret;
    env[FERRET_TOKEN_VARIABLE] = token;
    // Feature pane variables are last; refuse an incompletely registered launch.
    const steps = this.ports.launchSteps;
    if (steps !== undefined && !steps.sealed()) return err(LAUNCH_STEPS_UNSEALED);
    const located = await paneVariables(steps?.stores() ?? [], ferret);
    if (!located.ok) return located;
    Object.assign(env, located.value);
    reserveForLogin(env, login, loginOwnedEnv); // the login's value or none, whoever wrote it above
    await this.ports.recordLaunchSecrets?.(ferret, secretReferencesIn(JSON.stringify([parts, env])));
    // THE PROGRAM THIS LAUNCH RUNS, told to the Vault so a secret a reference resolves to is asked its own program limit.
    // Only when the launch references a secret at all (nothing is discovered otherwise); a harness that cannot say where
    // its program is answers `''`, which a program-limited secret fails closed on.
    const program = JSON.stringify([parts, env]).includes('${secret')
      ? await this.withinDeadline(harnessProgram(harness), '')
      : undefined;
    const resolved = await this.ports.vault.childEnvironment(ferret, env, subscriptionRefusal !== undefined, program);
    if (!resolved.ok)
      return err(
        resolved.error.code === 'subscription_login' && subscriptionRefusal !== undefined
          ? { kind: 'subscription_login' as const, sentence: subscriptionRefusal }
          : resolved.error.code === 'secret_limited' && resolved.error.sentence !== undefined
            ? { kind: 'secret_limited' as const, sentence: resolved.error.sentence }
            : `unknown secrets: ${resolved.error.unknown.join(', ')}`,
      );
    await this.ports.launchEnvironment?.write(ferret, recordedSwitches(env)).catch(() => undefined);
    return ok({ handle: resolved.value, admitted: program !== undefined });
  }

  private async abandon(
    record: FerretRecord,
    code: StartFailure['code'],
    reason: string,
    explained?: string,
  ): Promise<Result<FerretId, StartFailure>> {
    await this.settle(record, 'stopped', 'stopped', {
      kind: 'start_failed',
      // The harness's own fixed sentence, when it knew the screen, is the better one.
      ...(explained === undefined ? startExplanation({ reason }, record.folder) : { explained }),
    });
    return failed(code, reason);
  }

  private async settle(
    record: FerretRecord,
    state: FerretState,
    change: FerretChangedPayload['change'],
    cause?: FerretEndCause,
    keepLease = false,
  ): Promise<void> {
    if (this.tokens.revoke(record.id, this.ports.now())) await this.ports.saveTokens(this.tokens.snapshot());
    const { handle: _handle, cause: _before, ...rest } = record;
    await this.write(
      { ...rest, state, stateAt: this.ports.now(), ...(state === 'stopped' && cause !== undefined ? { cause } : {}) },
      record.state,
      change,
      // The one caller that keeps the lease is the live replacement of a pane (`releaseLive`), which relaunches next.
      keepLease,
    );
    if (state === 'stopped') {
      await this.ports.endWait?.(record.id).catch(() => undefined);
      // A lease that cannot be freed only delays a terminal claim: the daemon already reads a stopped session's as stale.
      if (!keepLease) await released(this.guards(), record.id);
    }
  }

  private async write(
    record: FerretRecord,
    previous: FerretState | undefined,
    change: FerretChangedPayload['change'],
    replacing = false,
  ): Promise<void> {
    await this.ports.save(record);
    this.registry.put(record);
    this.ports.changed({
      ferret: record.id,
      state: record.state,
      ...(previous === undefined ? {} : { previous }),
      change,
      ...(replacing ? { replacing: true as const } : {}),
    });
  }
}

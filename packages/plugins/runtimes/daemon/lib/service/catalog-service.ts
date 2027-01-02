/**
 * The account model's catalogue and its reviewed changes, as this daemon serves them
 * (docs/design/account-model.md §4, §7): what the machine has, read fresh on every call, and every
 * change a person can make to it, staged as a preview and applied in a second, explicit step.
 *
 * ## Reads
 *
 * The machine, components, profile and runtime reads answer the configuration IN EFFECT — the
 * configuration files, each at its last good version (docs/config-files.md) — and no configuration at
 * all as an empty model. Nothing is launched and no provider is called; the only facts outside the configuration
 * are the component files it names, the harness commands this daemon's one rule resolves, and the
 * credential statuses the credentials surface already knows.
 *
 * ## One change, one plan, one boundary
 *
 * A caller names ONE intent; {@link deriveAccountChange} derives the next model from the current one.
 * The model is materialised by the fleet library into the exact plan the provisioner previews, and the
 * apply writes the configuration files that change, every component document the change carries, and that plan inside the
 * provisioner's single rollback boundary — so a machine is never left declaring a runtime whose
 * directory was never made, or a component whose file was never written. Each document carries the
 * digest it was composed against, and the provisioner refuses one that moved.
 *
 * First-run import and clone are not configuration edits: they run their own executors (the setup and clone ports
 * U15 fills), reviewed and confirmed the same way. A change to ONE login (every `credential.*`) is not Runtimes' to
 * stage: it names the intent to Logins (`loginChanges`), which stages, previews and applies it. What stays here is
 * what Logins cannot see — a login a runtime still uses is refused FIRST, and a removal's runtimes move before it.
 *
 * ## Governed like every fleet change
 *
 * Who may stage or apply is the route's `fleet.configure`, which holds a caller off this host behind a
 * live passkey step-up. The order is: read the change, consume synchronously, check it is still current,
 * then act — restoring it only while it is certain nothing was attempted.
 */
import { keyRefused, type LoginLaunchStore, type StoreKind } from '@ferretry/plugin-logins/contract';
import type { AccountModel } from '../account/schema.ts';
import { standInsNamedBy, type StoodInLogin, stoodInLoginSentence } from '../account/runtimes-model.ts';
import { type ClaudeStatuslineCommand, skillFrontmatterKeys, skillSourceReference } from '../account/adapt.ts';
import {
  EMPTY_RUNTIME_IDS,
  shownAsNone,
  type RuntimeIds,
  renameRuntimeId,
  resolveRuntimeReference,
} from '../account/ids.ts';
import {
  FleetApplyFailureError,
  type FleetApplyPreview,
  type FleetDocumentWrite,
  type FleetLayout,
  type FleetModelApplyPlan,
  type FleetProvisioner,
} from '../provisioning.ts';
import type { FleetManifest, HarnessKind } from '../manifest.ts';
import { type MaterialiseBodies, materialiseFleet, type MaterialiseInput } from '../account/materialise.ts';
import { nextDisableExpiry } from '../account/disabled.ts';
import type { BudgetHolds } from '../account/disabled-runtime.ts';
import { parseSettings, settingsFormatOf, type SettingsObject } from '../settings.ts';
import type {
  AccountChange,
  ApplyOutcome,
  AutoResumeSummary,
  AccountChangeOutcome,
  AccountChangePreview,
  AccountChangeView,
  AgentControl,
  CatalogFormat,
  CatalogRefusalCode,
  ComponentCatalog,
  LayeredProfileCatalog,
  MachineAuthority,
  MachineView,
  ProfileDraftRequest,
  ProfileDraftView,
  RunningSession,
  RuntimeCatalog,
  RuntimeSettled,
  RuntimesHarnessKit,
} from '../../../contract/index.ts';
import { cap, type CallerGovernance } from '@ferretry/core-gate/contract';
import { ApiError } from '@ferretry/kernel/contract';
import {
  type ApplyAct,
  type ApplyBracket,
  type ApplyLeft,
  assertRequestLive,
  assertRequestLiveBetweenWrites,
  partlyAppliedOf,
  takesRuntimeOffItsLogin,
  writesInstructions,
} from './apply-bracket.ts';
import {
  type CatalogFacts,
  componentCatalog,
  componentUsage,
  machineView,
  profileCatalog,
  profileDraftView,
  runtimeCatalog,
  runtimesUsingCredential,
} from './catalog.ts';
import type { RuntimeRename, SessionStatus } from './foreign.ts';
import { harnessFactsOf } from './harness-facts.ts';
import { failedApplySentence } from './failed-apply.ts';
import { missingRows } from './missing-rows.ts';
import type { HomeLines } from '../account/one-pair.ts';
import { settleOutcome } from './settle.ts';
import type { OpenWindows } from './windows.ts';
import { expandAssetPath, joinPath } from '../paths.ts';
import type { ModelCatalogSources } from '../models/catalog.ts';
import {
  LoginChangeError,
  type LoginChangesApi,
  type LoginChange,
  type LoginChangeView,
  type LoginRuntimePreview,
  type LoginsApi,
} from '@ferretry/plugin-logins/contract';
import {
  loginChangeOf,
  loginRuntimePreview,
  modelAfterLoginChange,
  movedSentence,
  REFUSAL_CODES,
} from './login-changes.ts';
import { supportedKinds } from '../harness-kind.ts';
import type { RuntimeConfigWriter } from './ports.ts';
import {
  type AccountChangeFacts,
  type AccountComponentFile,
  type AccountPlanChange,
  deriveAccountChange,
  FleetMutationRefusal,
  isAccountPlanChange,
  isLoginAccountChange,
  type LoginAccountChange,
  type LoginRemoval,
} from './mutations.ts';
import { type FleetProposalRecord, FleetProposalRefusal, FleetProposalStore, redactProposal } from './proposals.ts';
import {
  type RuntimeSessionRecord,
  runningSessionsOn,
  type SessionRuntimeRename,
  sessionRunning,
} from './runtime-sessions.ts';
import {
  applyFailureSummary,
  applyResultSummary,
  homeLinesOfRuntimes,
  operationSummary,
  skippedWithinRuntimes,
} from './wire.ts';

// ── Refusals ─────────────────────────────────────────────────────────────────────────────────────

/** What a person is told when a login's removal fails after its runtimes moved, for a reason that is not Logins' own sentence. */
const LOGINS_COULD_NOT_FINISH = 'Logins could not finish removing it';

/** Every refusal this surface answers with, so a client branches on cause rather than on prose. */
export class FleetCatalogRefusal extends Error {
  constructor(
    readonly code: CatalogRefusalCode,
    message: string,
    /** Facts the answer carries beside its sentence (`landed` / `notLanded` of a partly applied change, `applying`). */
    readonly extra?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = 'FleetCatalogRefusal';
  }
}

/**
 * "What agents may control" turned back ON, from a device this request did not just prove a passkey
 * for (owner decision, T) — the same "adding access always asks" rule `docs/grants.md` states for
 * minting a pairing code and widening a device, reused rather than reinvented: a passkey proved FOR
 * THIS ACT, never the unlock alone and never a step-up merely inside its window. Turning one OFF, and
 * every act from the machine itself (loopback), never throws this.
 */
export class FleetCatalogFreshStepUpRequired extends Error {
  constructor() {
    super('turning an agent control back on from a remote device needs a passkey confirmation for it');
    this.name = 'FleetCatalogFreshStepUpRequired';
  }
}

/** What `apply` needs to enforce the fresh-passkey rule above. Absent reads as "no proof to take" — never as
 *  "trust it", so a boundary that forgot to wire this fails closed. `claim` TAKES the caller's fresh proof in one step
 *  (Gate's `claimFreshStepUp`) before the widening it allows, never reading the admission snapshot and spending after:
 *  of two requests admitted on one proof exactly one is answered `true`. No restore. */
export interface FreshStepUpContext {
  readonly claim: () => boolean;
  /** Whether the caller is a ferret (`callerIsAgent`): a ferret never widens what ferrets may do. */
  readonly agent: boolean;
}

// ── Ports ────────────────────────────────────────────────────────────────────────────────────────

/** The machine's configuration as one read: its format, its model, and the digest it was read at. */
export interface AccountDocumentReading {
  readonly format: CatalogFormat;
  /** The model in effect, or an empty one when there is no configuration. */
  readonly model: AccountModel;
  /** A digest of the fleet files in effect, or `ABSENT_DOCUMENT_REVISION` when there are none. */
  readonly revision: string;
  /**
   * What stands in, in THIS reading, for a part that could not be read (empty when every part was read). A plan carries
   * the list of the reading it was made from; nothing else answers for it.
   */
  readonly unreadable: readonly string[];
  /** Plain sentences about a saved setting read as unset (a default runtime that is no longer here); absent: none. */
  readonly notices?: readonly string[];
  /**
   * The environment logins whose variables stand in, in THIS reading. A model that names one (a runtime using it) is
   * never written ({@link standInsNamedBy}); a change that stops using it is.
   */
  readonly stoodInLogins: readonly StoodInLogin[];
  /** The runtimes that exist only because Ferretry derives them (no file holds them); absent: none known. */
  readonly derivedRuntimes?: ReadonlySet<string>;
  /** The profiles that exist only because Ferretry generates them (no file holds them); absent: none known. */
  readonly derivedProfiles?: ReadonlySet<string>;
  /** The model a runtime of a login is pinned to; absent: not known. */
  readonly pinnedModelOf?: AccountChangeFacts['pinnedModelOf'];
  /**
   * The writes that move the configuration files from this model to `next` (docs/config-files.md):
   * each changed file rewritten key by key with its comments kept, each file `next` drops removed —
   * every one carrying the revision it was composed against, which the provisioner checks. A `rename`
   * moves that runtime's file with its comments and re-points every other file that names it.
   */
  documents(next: AccountModel, rename?: RuntimeRename): readonly FleetDocumentWrite[];
}

/**
 * Who an executor acts for. A clone writes configuration files and machine settings, and what a caller may
 * write is decided per file by the operator's grants (docs/grants.md), so the executor is told the caller
 * rather than assuming one. Absent reads as "no standing": a settings write is refused, never allowed.
 */
export interface ExecutorCaller {
  /** The operator's grants for this caller; `governed: false` is somebody at this machine. */
  readonly governance: CallerGovernance | undefined;
  /** Whether the caller is a ferret. A ferret never widens what ferrets may do. */
  readonly agent: boolean;
  /**
   * TAKES the caller's fresh passkey proof for THIS act (`FreshStepUpContext.claim`): what lets a remote caller widen
   * agent control. Asked once, before the widening is written; `false` for a caller with no proof to take.
   */
  claim(): boolean;
  /**
   * Told, by name, what an executor left unfinished or waiting while it still answered `200` (a file held for the
   * owner, a file or a login's variables refused): structured state the boundary logs, so no sentence is ever parsed.
   * Absent: nobody listens.
   */
  left?(state: ApplyLeft): void;
  /**
   * Called before EACH owner write (the Vault, a login, a component, a settings file, a login's variables): throws
   * `499 request_aborted` once the request has ended, so an apply that already started stops before its next write.
   * What landed before stays landed (the owners' files are not one transaction). Absent: nobody can end the apply.
   */
  live?(): void;
}

/** A first-run import or a clone, carried out by its own executor (U15). */
export interface AccountChangeExecutor<Change extends AccountChange> {
  /** What applying would do, in words, for the confirm card. Writes nothing. */
  describe(change: Change, caller?: ExecutorCaller): Promise<string>;
  /** Do it. Answers the one-line summary of what was done. */
  execute(change: Change, caller?: ExecutorCaller): Promise<string>;
}

type SetupChange = Extract<AccountChange, { kind: 'setup.import' }>;
type CloneChange = Extract<AccountChange, { kind: 'clone.import' }>;

export interface FleetCatalogServiceDeps {
  /**
   * The configuration in effect. Throws when it exists and cannot be read. `fresh` loads it from disk
   * first rather than answering the last load — what judging a change stale needs, because an edit
   * saved a moment ago may not have been loaded yet.
   */
  document(fresh?: boolean): Promise<AccountDocumentReading>;
  /** One file a component names, by absolute path. `undefined` when it is absent or cannot be read. */
  readAsset(path: string): Promise<string | undefined>;
  /** What a document is now: its sha256, or `ABSENT_DOCUMENT_REVISION`. */
  documentRevision(path: string): Promise<string>;
  /** `ids.json`; `undefined` when there is none yet. */
  ids(): Promise<RuntimeIds | undefined>;
  /** The harness command this daemon's one rule resolves. Nothing is launched to find it. */
  locate(harness: HarnessKind): string | undefined;
  /** Why "not found" says nothing about this harness's tool (`harness-facts.ts`). Absent: it always counts. */
  toolSilent?(harness: HarnessKind): 'failed' | 'unasked' | undefined;
  /** What each harness's own plugin hands Runtimes, read live. Absent: no plugin gives any. */
  kits?(): ReadonlyMap<HarnessKind, RuntimesHarnessKit>;
  /**
   * Whether every wrapper file this plan would write already holds exactly that content on disk. A
   * republish whose manifest is unchanged still has to rewrite a wrapper whose harness path moved, which
   * the manifest does not record. Absent means the caller cannot say, and the manifest alone decides.
   */
  wrappersCurrent?(plan: FleetModelApplyPlan): Promise<boolean>;
  /** Whether an MCP server's command resolves on this machine (K6). */
  commandExists(command: string): boolean;
  /** Every session's status, to count the running ones (E20, E32). */
  sessionStatuses(): Promise<readonly SessionStatus[]>;
  /**
   * Every session's runtime facts, for the sessions a runtime removal or rename names. Absent means
   * this daemon cannot say, and the confirm card says only what it knows.
   */
  sessionRecords?(): Promise<readonly RuntimeSessionRecord[]>;
  /**
   * Re-point every session record on a renamed runtime at its new name, once the rename has applied.
   * Answers how many moved. A record it could not rewrite still resolves through `ids.json`.
   */
  renameSessions?(rename: SessionRuntimeRename): Promise<number>;
  machineName(): string;
  /**
   * The required Logins contract: safe status and email facts, never credential material — and `changes`, through which
   * every `credential.*` change is staged and applied (Logins owns the login files).
   */
  readonly credentials: Pick<LoginsApi, 'list'>;
  /** Writing a login: Logins stages and applies it (`LoginChangesPort`). */
  readonly loginChanges: LoginChangesApi;
  /** A warning for the daemon log: a message and fields that carry names and kinds, never values or a lower layer's text. */
  readonly warn?: (message: string, fields: Readonly<Record<string, string>>) => void;
  /** Writes the configuration documents of a change. GAP(kernel): no plugin config write port; see `ports.ts`. */
  readonly configWriter: RuntimeConfigWriter;
  /**
   * Asked BEFORE any configuration document is written, by every path that writes one (an apply, an install, a setup
   * or a clone). Throws a plain sentence when this machine cannot take the change at all, so that no document lands
   * under a refusal that says "nothing was changed". Absent: nothing refuses ahead of a write.
   */
  preflight?(): Promise<void>;
  readonly provisioner: Pick<FleetProvisioner, 'preview' | 'apply'> &
    Partial<Pick<FleetProvisioner, 'homeStanding' | 'homesStand'>>;
  /** Which windows run in the runtimes' homes, asked before a launch file's home is settled. Absent: none does. */
  readonly windows?: OpenWindows;
  readonly layout: FleetLayout;
  /** A fresh runtime id (a UUID). */
  mint(): string;
  /** 22 URL-safe characters for a change handle. */
  mintId(): string;
  now(): number;
  /** Claude's statusLine command, bound to `claudeStatuslineCommand(binary, own)`. */
  readonly claudeStatusline: ClaudeStatuslineCommand;
  /** The `fy` executable a wrapper runs to claim a conversation. */
  readonly fyCommand: string;
  /** The person's own Codex home, when it can be named. */
  readonly hostCodexHome?: string;
  /** Whether the installed Claude accepts `--permission-mode auto` (O4), measured on the pinned version. */
  readonly acceptsAutoPermissionMode: boolean;
  /** The model catalogs and presets in effect (docs/model-catalog.md): what each runtime offers and pins. */
  modelCatalogs?(): Promise<ModelCatalogSources>;
  /** Where Logins keeps each Ferretry-kept login (`LoginsApi.launchStores`): how a wrapper and a home reach its sign-in. */
  loginStores?(): Promise<readonly LoginLaunchStore[]>;
  /** What the store of each signed-in login holds (`LoginsApi.signInKinds`): whether an address of a profile counts beside it. */
  signInKinds?(): Promise<Readonly<Record<string, StoreKind>>>;
  /** `fy` by its full path, where the daemon has one beside it. */
  fyProgram?(): Promise<string | undefined>;
  /** The fleet manifest as it is published now, unparsed; `undefined` when there is none. */
  publishedManifest?(): Promise<unknown>;
  /** Whether a publish keeps the models of the last rows for now (`models/last-row.ts`). */
  keepsModels?(): boolean;
  /** The last auto-resume pass after a restart, for the Machine view; `null` when none has run. */
  lastAutoResume?(): Promise<AutoResumeSummary | null>;
  /** What agents may control now: `limits.yaml` is Ferrets' file, and the Machine view shows what it says, never a copy. */
  agentControl?(): Promise<AgentControl>;
  /**
   * The logins their spend budget holds now (docs/budgets.md), published unavailable exactly as a disabled
   * login is. Absent: no budget holds anything.
   */
  budgetHolds?(): BudgetHolds;
  /** The first-run import and clone executors. Absent means "not available on this machine yet". */
  readonly executors?: {
    readonly setup?: AccountChangeExecutor<SetupChange>;
    readonly clone?: AccountChangeExecutor<CloneChange>;
  };
}

/** What Logins says of the sign-ins at a publish, and the program a launch file asks through; nothing on a machine wired without it. */
export async function signInFacts(
  deps: Pick<FleetCatalogServiceDeps, 'loginStores' | 'signInKinds' | 'fyProgram'>,
): Promise<Pick<MaterialiseInput, 'loginStores' | 'signInKinds' | 'fyProgram'>> {
  const [loginStores, signInKinds, fyProgram] = await Promise.all([
    deps.loginStores?.(),
    deps.signInKinds?.(),
    deps.fyProgram?.(),
  ]);
  return {
    ...(loginStores === undefined ? {} : { loginStores }),
    ...(signInKinds === undefined ? {} : { signInKinds }),
    ...(fyProgram === undefined ? {} : { fyProgram }),
  };
}

/** The budget holds every publish carries (docs/budgets.md), or nothing when none are known. */
export function budgetHoldsOf(deps: Pick<FleetCatalogServiceDeps, 'budgetHolds'>): {
  readonly budgetHolds?: BudgetHolds;
} {
  const holds = deps.budgetHolds?.();
  return holds === undefined || Object.keys(holds).length === 0 ? {} : { budgetHolds: holds };
}

/**
 * The budget holds as one comparable string. A plan publishes a held login's wrappers unavailable, so a plan made under
 * one set of holds must not be applied under another: the pause Usage reports between a preview and its apply would
 * otherwise publish a runnable wrapper for a login its budget has stopped. Neither the order of the logins nor the
 * order a hold's fields were built in matters: each hold is read field by field in one fixed order, so two equal holds
 * are one key.
 */
const holdsKey = (holds: BudgetHolds | undefined): string =>
  JSON.stringify(
    Object.entries(holds ?? {})
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([login, hold]) => [login, hold.period, hold.level, hold.limitUsd, hold.resetsAtMs, hold.timeZone]),
  );

// ── Running sessions ─────────────────────────────────────────────────────────────────────────────

/** How many of these sessions are still running. */
const countRunningSessions = (statuses: readonly SessionStatus[]): number => statuses.filter(sessionRunning).length;

/**
 * Whether a planned manifest says what the published one already says, the moment it was made
 * aside. Anything else that differs — a model, a default, a catalog — is worth publishing again.
 */
function sameManifest(planned: { readonly generatedAt: string }, published: unknown): boolean {
  if (published === null || typeof published !== 'object') return false;
  const { generatedAt: _planned, ...next } = planned;
  const { generatedAt: _published, ...current } = published as { readonly generatedAt?: unknown };
  return JSON.stringify(next) === JSON.stringify(current);
}

// ── Component bodies ─────────────────────────────────────────────────────────────────────────────

/** A document that parses, or nothing: an unreadable body is reported by the plan, not here. */
function parsed(text: string | undefined, format: 'json' | 'toml' | undefined): SettingsObject | undefined {
  if (text === undefined || format === undefined) return undefined;
  try {
    return parseSettings(text, format);
  } catch {
    return undefined;
  }
}

/** The bodies a materialisation reads, and each hooks file's text as the edit screen shows it. */
interface ReadBodies extends MaterialiseBodies {
  readonly hooksTexts: Readonly<Record<string, string>>;
}

/** The configuration's file paths are relative to the asset tree, or `~`/absolute. */
const assetPath = (layout: FleetLayout, file: string): string =>
  expandAssetPath(file, layout.userHome, layout.assetsDirectory);

// ── Proposals ────────────────────────────────────────────────────────────────────────────────────

/** What a staged change holds: the exact plan and documents, or the executor it runs. */
type ChangePayload =
  | {
      readonly kind: 'apply';
      /** The set takes a runtime off its login or into a shell it was not in (`takesRuntimeOffItsLogin`): a held write, so it asks for the passkey first. */
      readonly takesRuntimeOffLogin: boolean;
      readonly plan: FleetModelApplyPlan;
      /** What stood in for an unread part in the reading this plan was made from: the plan answers for itself. */
      readonly unreadable: readonly string[];
      /** The budget holds this plan was made under ({@link holdsKey}); an apply under other holds is refused as stale. */
      readonly holds: string;
      readonly documents: readonly FleetDocumentWrite[];
      readonly preview: Extract<AccountChangePreview, { kind: 'apply' }>;
      readonly consequences: readonly string[];
    }
  | {
      /** A change to one login, held by Logins under `loginChangeId`; a removal's runtimes move first, as `before`. */
      readonly kind: 'login';
      readonly loginChangeId: string;
      /** Logins' reference additions, computed from the held derived writes at staging. */
      readonly addsSecretReferences: boolean;
      /** What Logins called the change at staging, said again when it lands. */
      readonly summary: string;
      readonly before?: Extract<ChangePayload, { kind: 'apply' }>;
      readonly preview: Extract<AccountChangePreview, { kind: 'apply' | 'sign-out' }>;
      readonly consequences: readonly string[];
    }
  | {
      readonly kind: 'executor';
      readonly preview: Extract<AccountChangePreview, { kind: 'executor' }>;
      /** Runs the executor on exactly the change that was described, for whoever applies it. */
      readonly run: (caller: ExecutorCaller | undefined) => Promise<string>;
      readonly consequences: readonly string[];
    };

type ChangeRecord = FleetProposalRecord<ChangePayload, AccountChange>;

const PROPOSAL_CODES = {
  unknown: 'fleet_change_unknown',
  expired: 'fleet_change_expired',
  consumed: 'fleet_change_consumed',
  exhausted: 'fleet_change_refused',
  applying: 'fleet_change_consumed',
} as const satisfies Record<FleetProposalRefusal['problem'], CatalogRefusalCode>;

const COMMITTED: ReadonlySet<string> = new Set(['committed', 'committed-with-history-failure']);

/** Configuration and component documents are private: they name everything a runtime runs with. */
const DOCUMENT_MODE = 0o600;

/** The sentence a change is refused with while something stands in for a document that could not be read. */
export const unreadableSentence = (unreadable: readonly string[]): string =>
  `nothing was changed: ${unreadable.length === 1 ? 'a part of this machine' : `${String(unreadable.length)} parts of this machine`} could not be read from the Runtimes plugin, and a home written without ${unreadable.length === 1 ? 'it' : 'them'} would replace what is there (${unreadable.join('; ')})`;

const errorMessage = (error: unknown): string =>
  error instanceof Error && error.message.length > 0 ? error.message : String(error);

/** The change as a view repeats it: a component's text is reported by size, never echoed back. */
function stagedChange(change: AccountChange): AccountChange {
  if (change.kind !== 'component.put' || change.content === undefined) return change;
  const { content: _reportedBySize, ...rest } = change;
  return rest;
}

/**
 * The runtimes a component edit lands on even when no catalogue row reads differently: a new text for
 * an instructions, settings or hooks file changes what those runtimes launch with, and the catalogue
 * never shows file text.
 */
const textUsers = (model: AccountModel, change: AccountPlanChange | LoginRemoval): ReadonlySet<string> =>
  change.kind === 'component.put' && change.content !== undefined
    ? new Set(componentUsage(model, `${change.component.kind}/${change.name}`).runtimes)
    : new Set();

// ── Authority ────────────────────────────────────────────────────────────────────────────────────

/**
 * What this caller may do to the machine, as the operator's grants decided it for this request.
 *
 * `mayApply` is `fleet.configure`, and the refusal travels with it because `false` has four different
 * remedies — `step-up-required` among them, which the caller answers with its passkey.
 *
 * AN ABSENT GOVERNANCE IS THE STRICTER READING. The served route declares a capability and so always
 * has one built — but "nobody could tell me where this caller stands" must never render as an open
 * Apply button.
 */
function machineAuthority(governance: CallerGovernance | undefined): MachineAuthority {
  if (governance === undefined) return { mayApply: false, applyRefusal: 'undetermined' };
  const configure = governance.decide(cap('fleet', 'configure'));
  return { mayApply: configure.allowed, applyRefusal: configure.refusal };
}

// ── The service ──────────────────────────────────────────────────────────────────────────────────

export class FleetCatalogService {
  readonly #changes: FleetProposalStore<ChangePayload, AccountChange>;
  /** What the last apply left as it was, by runtime id. Memory only: it ends with the daemon or the next apply. */
  #skipped: Readonly<Record<string, readonly string[]>> = {};
  /** What the last apply did with the lines of each home that are not the profile's (`account/one-pair.ts`). Memory only, as above. */
  #homeLines: Readonly<Record<string, HomeLines>> = {};

  constructor(private readonly deps: FleetCatalogServiceDeps) {
    this.#changes = new FleetProposalStore<ChangePayload, AccountChange>({
      now: () => deps.now(),
      mintId: () => deps.mintId(),
    });
  }

  /**
   * The runtimes on a login as a change to it would leave them (Logins' `logins.used-by` hook, `after`): each with its
   * resulting launch status, read from the model with the change applied. Nothing is written.
   */
  async runtimesAfterLoginChange(change: LoginChange): Promise<readonly LoginRuntimePreview[]> {
    if (change.kind === 'login.add' || change.kind === 'login.signout' || change.kind === 'login.remove') return [];
    const reading = await this.#read();
    const onIt = new Set(runtimesUsingCredential(reading.model, change.id));
    if (onIt.size === 0) return [];
    const candidate = modelAfterLoginChange(reading.model, change);
    const catalog = runtimeCatalog(candidate, await this.#facts({ ...reading, model: candidate }));
    return catalog.runtimes.filter(runtime => onIt.has(runtime.name)).map(loginRuntimePreview);
  }

  /** `GET /v1/fleet/machine`, with what this caller may do to it. */
  async machine(governance: CallerGovernance | undefined): Promise<MachineView> {
    const reading = await this.#read();
    const view = machineView(reading.model, await this.#facts(reading), machineAuthority(governance));
    return reading.notices === undefined ? view : { ...view, notices: [...reading.notices] };
  }

  /** `GET /v1/fleet/components`. */
  async components(): Promise<ComponentCatalog> {
    const reading = await this.#read();
    return componentCatalog(reading.model, await this.#facts(reading));
  }

  /** `GET /v1/fleet/profiles`. */
  async profiles(): Promise<LayeredProfileCatalog> {
    const reading = await this.#read();
    return profileCatalog(reading.model, await this.#facts(reading));
  }

  /** The earliest `disabled.until` still ahead on any login or runtime (ms), or `undefined` when none is. */
  /** The budget holds a publish carries, or nothing when none are known. */
  #budgetHolds(): { readonly budgetHolds?: BudgetHolds } {
    return budgetHoldsOf(this.deps);
  }

  async nextDisableExpiry(): Promise<number | undefined> {
    const { model } = await this.#read();
    return nextDisableExpiry(
      [...Object.values(model.credentials), ...Object.values(model.runtimes)].map(entry => entry.disabled),
      this.deps.now(),
    );
  }

  /**
   * The runtime a name it used to carry answers to now, from `ids.json` (`formerNames`), or `undefined` when no runtime
   * claims it. A start of a session record a rename did not reach resolves through this. Throws when `ids.json` exists
   * and cannot be read, so the caller refuses rather than reporting a runtime that exists as one that does not.
   */
  async currentRuntimeName(former: string): Promise<string | undefined> {
    // Ids moved aside by an interrupted apply read as "none" here, as they did before: only a planner refuses.
    const ids = await this.deps.ids().catch(shownAsNone);
    const found = ids === undefined ? undefined : resolveRuntimeReference(ids, former);
    return found?.matched === 'former-name' ? found.name : undefined;
  }

  /** `GET /v1/fleet/runtimes`. */
  async runtimes(): Promise<RuntimeCatalog> {
    const reading = await this.#read();
    return runtimeCatalog(reading.model, await this.#facts(reading));
  }

  /**
   * Publish the configuration AS IT ALREADY IS again, when what it publishes would now read differently
   * (docs/model-catalog.md): a model catalog changed — a newer one was fetched, `config/models/` was
   * edited, or this build carries a newer built-in one — so the runtimes' models, defaults and tier
   * pins move with it, and no login has to be edited. No configuration file is written, and a fleet
   * whose manifest would be identical is left exactly as it is.
   *
   * Answers what it did. A machine with no fleet yet, or one wired without catalogs, has nothing to do — unless the
   * caller says `rebuild`: the published manifest could not be read, so it is derived again from the configuration
   * exactly as an apply derives it (an apply plans without catalogs on such a machine too), and the catalogs a
   * moved-catalog republish waits for are not what rebuilding it needs.
   *
   * It runs under the same one-at-a-time section as an apply ({@link FleetCatalogService.apply}): a republish that read
   * the model, then waited while an apply of another model committed, would otherwise land a plan made from the model
   * BEFORE that apply and prune what the apply added.
   */
  async republish(options: { readonly rebuild?: boolean } = {}): Promise<'applied' | 'unchanged' | 'skipped'> {
    return await this.#exclusively(async () => await this.#republish(options.rebuild === true));
  }

  /**
   * Publish the fleet from the configuration files as they stand: what the daemon does once after start and after every
   * change to a file Runtimes reads (v4 published after each configuration load). It is {@link republish} with
   * `rebuild`, because no model catalog is what moved: a machine whose files an owner wrote, edited or converted gets
   * its homes, wrappers and manifest with no write through a route first. A machine with no fleet files has nothing to
   * publish, and a fleet whose manifest would be identical is left exactly as it is.
   */
  async publishFromFiles(): Promise<'applied' | 'unchanged' | 'skipped'> {
    return await this.#exclusively(async () => await this.#republish(true));
  }

  /**
   * Publish when a runtime has no row yet, or its row is another tool's: a tool that has come since a login was saved changes what
   * that login runs while no file moved. With every row there it writes nothing, whatever else would read differently now, and it
   * never leaves a runtime with fewer models than it was published with (`missing-rows.ts`).
   */
  async publishMissing(): Promise<'applied' | 'unchanged' | 'skipped'> {
    return await this.#exclusively(async () => await this.#republish(true, true));
  }

  /**
   * Settle the home of one runtime for a launch file that is about to start it: `changed` when its files were written anew, so the
   * launch file starts itself once more. A publish of what the files say already, as {@link publishFromFiles} makes. `pid` is the launch
   * file's own number: it is believed of a program that runs this very launch file, and only while it waits here (`windows.ts`).
   */
  async settle(name: string, pid: number): Promise<RuntimeSettled> {
    const before = await this.#publishedAt();
    const work = async () => await this.#exclusively(async () => await this.#settle(name, before));
    return await (this.deps.windows?.asking(pid, work) ?? work());
  }

  async #publishedAt(): Promise<string | undefined> {
    return ((await this.deps.publishedManifest?.()) as FleetManifest | undefined)?.generatedAt;
  }

  async #settle(name: string, before: string | undefined): Promise<RuntimeSettled> {
    try {
      const reading = await this.#read(true);
      const runtime = reading.model.runtimes[name];
      if (runtime === undefined) return { outcome: 'refused', reason: `There is no runtime called "${name}".` };
      const { plan, published } = await this.#planNow(reading, await this.#modelCatalogs());
      const settled = await settleOutcome(
        { name, login: runtime.credential, plan, published },
        {
          ...(this.deps.provisioner.homeStanding === undefined
            ? {}
            : { homeStanding: this.deps.provisioner.homeStanding.bind(this.deps.provisioner) }),
          ...(this.deps.windows === undefined ? {} : { windows: this.deps.windows }),
          publish: async () => {
            if (this.#toolsUnasked(published))
              throw new FleetCatalogRefusal(
                'fleet_change_refused',
                'Ferretry is still starting. Try again in a moment.',
              );
            await this.#publish(plan);
          },
        },
      );
      // Published while it waited for its turn: the launch file that asks is an older one.
      return settled.outcome === 'settled' && published?.generatedAt !== before ? { outcome: 'changed' } : settled;
    } catch (error) {
      if (error instanceof FleetCatalogRefusal) return { outcome: 'refused', reason: error.message };
      throw error;
    }
  }

  /** {@link republish} for a caller that already holds the section (a login change republishes from inside its apply). */
  async #republish(rebuild = false, onlyMissing = false): Promise<'applied' | 'unchanged' | 'skipped'> {
    const reading = await this.#read(true);
    const sources = await this.#modelCatalogs();
    if (reading.format === 'none' || (sources.modelCatalogs === undefined && !rebuild)) return 'skipped';
    // Logins that could not be read answer NO catalogs at all (`adapters/model-sources.ts`); a machine always holds the built-in ones.
    if (onlyMissing && Object.keys(sources.modelCatalogs?.catalogs ?? {}).length === 0) return 'skipped';
    const { plan, published } = await this.#planNow(reading, sources);
    if (onlyMissing) {
      const rows = missingRows(published, plan.manifest);
      if (rows !== 'missing') return rows === 'complete' ? 'unchanged' : 'skipped';
    }
    // While the plugins start a runtime would be written without its models, so the list stays: the publish after the start follows.
    if (this.#toolsUnasked(published)) return 'skipped';
    // Neither the manifest nor a launch file says what a settings or an instructions file says: the homes themselves are asked.
    if (
      sameManifest(plan.manifest, published) &&
      (await this.deps.wrappersCurrent?.(plan)) !== false &&
      (await this.deps.provisioner.homesStand?.(plan)) !== false
    )
      return 'unchanged';
    await this.#publish(plan);
    return 'applied';
  }

  #toolsUnasked(published: FleetManifest | undefined): boolean {
    return (published?.accounts ?? []).some(row => this.deps.toolSilent?.(row.kind) === 'unasked');
  }

  /** The plan of the configuration as it stands, and the manifest it would replace. */
  async #planNow(
    reading: AccountDocumentReading,
    sources: { readonly modelCatalogs?: ModelCatalogSources },
  ): Promise<{ readonly plan: FleetModelApplyPlan; readonly published: FleetManifest | undefined }> {
    // A reading that holds a stand-in is never published: it would replace what the homes hold with what stands in. This is
    // the guard every caller of a republish (a timer, a budget pause, a login change) passes through.
    if (reading.unreadable.length > 0)
      throw new FleetCatalogRefusal('fleet_change_refused', unreadableSentence(reading.unreadable));
    const standingIn = standInsNamedBy(reading.model, reading.stoodInLogins);
    if (standingIn.length > 0) throw new FleetCatalogRefusal('fleet_change_refused', stoodInLoginSentence(standingIn));
    const published = (await this.deps.publishedManifest?.()) as FleetManifest | undefined;
    try {
      const plan = materialiseFleet({
        model: reading.model,
        ...(this.deps.keepsModels?.() === true && published !== undefined ? { last: published } : {}),
        layout: this.deps.layout,
        ids: (await this.deps.ids()) ?? EMPTY_RUNTIME_IDS,
        mint: () => this.deps.mint(),
        generatedAt: new Date(this.deps.now()).toISOString(),
        bodies: await this.#bodies(reading.model),
        claudeStatusline: this.deps.claudeStatusline,
        fyCommand: this.deps.fyCommand,
        ...harnessFactsOf(this.deps),
        ...(this.deps.hostCodexHome === undefined ? {} : { hostCodexHome: this.deps.hostCodexHome }),
        acceptsAutoPermissionMode: this.deps.acceptsAutoPermissionMode,
        ...this.#budgetHolds(),
        ...sources,
        ...(await signInFacts(this.deps)),
      });
      return { plan, published };
    } catch (error) {
      throw new FleetCatalogRefusal('fleet_change_refused', errorMessage(error));
    }
  }

  async #publish(plan: FleetModelApplyPlan): Promise<void> {
    try {
      const result = await this.deps.provisioner.apply(plan, []);
      this.#homeLines = homeLinesOfRuntimes(result.homeLines, plan.manifest.accounts, this.#homeLines);
    } catch (error) {
      throw new FleetCatalogRefusal('fleet_change_failed', errorMessage(error));
    }
  }

  /** `POST /v1/fleet/profiles/preview`: a profile's layers before they are saved. Writes nothing. */
  async previewProfile(request: ProfileDraftRequest): Promise<ProfileDraftView> {
    const reading = await this.#read();
    return profileDraftView(reading.model, request, await this.#facts(reading));
  }

  /**
   * Stage one change: derive it, plan it, preview it, and hold it — writing nothing. A change that
   * cannot be applied is refused now rather than stored, because a proposal nobody can apply is
   * worse than a refusal nobody stored.
   */
  async propose(change: AccountChange, caller?: ExecutorCaller): Promise<AccountChangeView> {
    const reading = await this.#read();
    const staged = await this.#stage(reading, change, caller);
    // The page asks again at every pick: only its newest answer holds one of the few places for changes awaiting review.
    if (change.kind === 'profile.remove')
      this.#changes.drop(held => held.kind === 'profile.remove' && held.name === change.name);
    const record = this.#proposals(() =>
      this.#changes.open({
        revision: reading.revision,
        mutation: change,
        payload: staged.payload,
        summary: staged.summary,
      }),
    );
    return this.#view(record);
  }

  /** `GET /v1/fleet/proposals/:id`. */
  async read(id: string): Promise<AccountChangeView> {
    return this.#view(this.#proposals(() => this.#changes.require(id)));
  }

  /**
   * Apply exactly the change that was reviewed.
   *
   * Spend, then await: two applies arriving together must not both find it pending. If it never reaches
   * the host — the configuration moved — it is put back, because nothing about the host changed.
   *
   * `freshStepUp` is the one extra rule on top of the ordinary `fleet.configure` step-up: a clone that
   * takes "what agents may control" and turns one back ON, for a caller this host does not govern, needs a
   * passkey proved for THIS act (`docs/grants.md`). `machine.settings` no longer carries that fact: it
   * is `limits.yaml`'s, written through the kernel's config route.
   */
  async apply(
    id: string,
    governance: CallerGovernance | undefined,
    freshStepUp?: FreshStepUpContext,
    bracket?: ApplyBracket,
  ): Promise<AccountChangeOutcome> {
    return await this.#exclusively(async () => await this.#applyReviewed(id, governance, freshStepUp, bracket));
  }

  /**
   * Applies, catalogue installs and the rest of this service's changes run ONE AT A TIME, each judging "has the
   * configuration moved since it was reviewed" only once the one before it has landed. The configuration is several
   * owners' files now and a patch of keys carries no per-file etag, so the revision check is what refuses a plan made
   * from a model an earlier apply has since changed: run beside that apply it would pass, and its plan would then
   * prune what the first one added. The first-run import and the clone run here too: their executors are reached only
   * through {@link apply}, never on their own, so a setup apply and a profile layer change take turns on the same files.
   */
  async serialise<T>(act: () => Promise<T>): Promise<T> {
    return await this.#exclusively(act);
  }

  async #exclusively<T>(act: () => Promise<T>): Promise<T> {
    const run = this.#applyTail.then(act, act);
    this.#applyTail = run.then(
      () => undefined,
      () => undefined,
    );
    return await run;
  }

  #applyTail: Promise<void> = Promise.resolve();

  async #applyReviewed(
    id: string,
    governance: CallerGovernance | undefined,
    freshStepUp?: FreshStepUpContext,
    bracket?: ApplyBracket,
  ): Promise<AccountChangeOutcome> {
    if (governance === undefined) {
      throw new ApiError(403, 'this daemon cannot say whether this caller may change the fleet', 'forbidden');
    }
    // A request that ended while it waited its turn writes nothing and consumes nothing.
    // Only an id this catalogue holds is ever named in the log (`apply-act.ts`); anything else is a fixed code there.
    if (this.#changes.knows(id)) bracket?.known?.();
    assertRequestLive(bracket);
    const record = this.#proposals(() => this.#changes.consume(id));
    const kind = record.mutation.kind;
    let act: ApplyAct | undefined;
    try {
      // Logins holds the exact derived edit; checking the submitted credential shape misses preset metadata.
      const { payload } = record;
      const needsOwnConfirmation =
        payload.kind === 'login'
          ? // Removing a login's file waits for the owner whatever stood on it (Logins' own rule for its files).
            kind === 'credential.remove' ||
            payload.addsSecretReferences ||
            payload.before?.takesRuntimeOffLogin === true
          : payload.kind === 'apply' && (writesInstructions(payload.documents) || payload.takesRuntimeOffLogin);
      // A change that asks for ITS OWN passkey is compared with the files FIRST (a read, nothing written): a stale one is refused
      // before the passkey is asked for, so no proof is used up for a change that is then refused. An import keeps today's order
      // (its act opens first, so no path runs it outside the act); the check after the proof stays for every change.
      if (needsOwnConfirmation) await this.#assertCurrent(record);
      assertRequestLive(bracket);
      act = bracket?.open?.(kind, needsOwnConfirmation);
      // Again, now that the proof is taken: the early read only saves the passkey, this one is the guard.
      await this.#assertCurrent(record);
      assertRequestLive(bracket);
    } catch (error) {
      act?.end();
      this.#changes.restore(record);
      throw error;
    }
    const caller: ExecutorCaller = {
      governance,
      agent: freshStepUp?.agent === true,
      // `act.covered` is read LIVE each time: an act that ended (the request ended) never covers a later claim.
      claim: () => act?.covered === true || freshStepUp?.claim() === true,
      live: () => assertRequestLiveBetweenWrites(bracket),
      ...(bracket?.left === undefined ? {} : { left: (state: ApplyLeft) => bracket.left?.(state, kind) }),
    };
    let outcome: AccountChangeOutcome;
    try {
      outcome = await this.#execute(record, caller);
    } catch (error) {
      // Cut short after some of it landed, for ANY reason: the change stays spent, and a re-read says what landed and what did not.
      const partial = partlyAppliedOf(error);
      if (partial !== undefined) {
        record.landed = partial.landed;
        record.notLanded = partial.notLanded;
      }
      // Refused before anything was written, asking for a passkey: the same change can be applied once it is proved.
      if (error instanceof FleetCatalogFreshStepUpRequired) this.#changes.restore(record);
      // The request ended and no write had landed (a failure after a first write always names what landed, above): the
      // change is NOT spent. A re-read says it was not applied and a retry may run it; it is never "already applied".
      if (partial === undefined && error instanceof ApiError && error.code === 'request_aborted')
        this.#changes.restore(record);
      // Logins refused the change it held (it keeps it reviewable), and no runtime had moved: so does this one.
      if (
        error instanceof FleetCatalogRefusal &&
        (error.code === 'fleet_change_refused' || error.code === 'fleet_change_stale') &&
        record.payload.kind === 'login' &&
        record.payload.before === undefined
      )
        this.#changes.restore(record);
      // A fleet plan refused ahead of any write (a stand-in, a changed configuration, a changed spend budget) applied
      // nothing, so the proposal is not spent: a retry is refused for the same true reason, or applies once it clears.
      if (
        error instanceof FleetCatalogRefusal &&
        (error.code === 'fleet_change_refused' || error.code === 'fleet_change_stale') &&
        record.payload.kind === 'apply'
      )
        this.#changes.restore(record);
      throw error;
    } finally {
      this.#changes.settle(record);
      act?.end();
    }
    return outcome;
  }

  // ── Reading ────────────────────────────────────────────────────────────────────────────────────

  async #read(fresh = false): Promise<AccountDocumentReading> {
    try {
      return await this.deps.document(fresh);
    } catch (error) {
      throw new FleetCatalogRefusal(
        'fleet_catalog_unreadable',
        `this machine's fleet configuration could not be read: ${errorMessage(error)}`,
      );
    }
  }

  /** The component bodies the model names, with the documents a change is about to write in their place. */
  async #bodies(model: AccountModel, pending: readonly AccountComponentFile[] = []): Promise<ReadBodies> {
    const layout = this.deps.layout;
    const overlay = new Map(pending.map(file => [assetPath(layout, file.file), file.content]));
    const text = async (file: string): Promise<string | undefined> => {
      const path = assetPath(layout, file);
      return overlay.get(path) ?? (await this.deps.readAsset(path));
    };
    const instructions: Record<string, string> = {};
    for (const [name, component] of Object.entries(model.components.instructions)) {
      // The text Runtimes' own item holds is the body; otherwise the file in the asset tree is read.
      if (component.text !== undefined) {
        instructions[name] = component.text;
        continue;
      }
      if (component.file === undefined) continue;
      const body = await text(component.file);
      if (body !== undefined) instructions[name] = body;
    }
    const settings: Record<string, SettingsObject> = {};
    for (const [name, component] of Object.entries(model.components.settings)) {
      // A document the owning plugin projected is the body; otherwise the file in the asset tree is read.
      if (component.document !== undefined) {
        settings[name] = component.document;
        continue;
      }
      if (component.file === undefined) continue;
      const body = parsed(await text(component.file), settingsFormatOf(this.deps.kits?.(), component.harness));
      if (body !== undefined) settings[name] = body;
    }
    const hooks: Record<string, SettingsObject> = {};
    const hooksTexts: Record<string, string> = {};
    for (const [name, component] of Object.entries(model.components.hooks)) {
      if (component.document !== undefined) {
        hooks[name] = component.document;
        hooksTexts[name] = JSON.stringify(component.document, undefined, 2);
        continue;
      }
      if (component.file === undefined) continue;
      const raw = await text(component.file);
      const body = parsed(raw, 'json');
      if (body === undefined) continue;
      hooks[name] = body;
      hooksTexts[name] = raw as string;
    }
    const skillFrontmatter: Record<string, readonly string[]> = {};
    const items = new Set(Object.values(model.components.skills).flatMap(component => component.items));
    for (const item of [...items].toSorted()) {
      const body = await text(`${skillSourceReference(item)}/SKILL.md`);
      if (body !== undefined) skillFrontmatter[item] = skillFrontmatterKeys(body);
    }
    return { instructions, settings, hooks, skillFrontmatter, hooksTexts };
  }

  async #runningSessions(): Promise<number> {
    return countRunningSessions(await this.deps.sessionStatuses());
  }

  async #facts(reading: AccountDocumentReading, read?: ReadBodies): Promise<CatalogFacts> {
    const bodies = read ?? (await this.#bodies(reading.model));
    const missingCommands = new Set(
      Object.values(reading.model.components.mcp)
        .flatMap(component => (component.command === undefined ? [] : [component.command]))
        .filter(command => !this.deps.commandExists(command)),
    );
    return {
      format: reading.format,
      machineName: this.deps.machineName(),
      tools: Object.fromEntries(supportedKinds().map(kind => [kind, this.deps.locate(kind)])) as CatalogFacts['tools'],
      runningSessions: await this.#runningSessions(),
      runtimeIds: await this.#runtimeIds(),
      skipped: this.#skipped,
      homeLines: this.#homeLines,
      settingsBodies: bodies.settings ?? {},
      instructionBodies: bodies.instructions ?? {},
      skillFrontmatter: bodies.skillFrontmatter ?? {},
      hooksTexts: bodies.hooksTexts,
      userHome: this.deps.layout.userHome,
      missingCommands,
      credentialStatus: await this.#credentialStatus(),
      ...(this.deps.signInKinds === undefined ? {} : { signInKinds: await this.deps.signInKinds() }),
      acceptsAutoPermissionMode: this.deps.acceptsAutoPermissionMode,
      ...(this.deps.kits === undefined ? {} : { kits: this.deps.kits() }),
      lastAutoResume: (await this.deps.lastAutoResume?.()) ?? null,
      ...(this.deps.agentControl === undefined ? {} : { agentControl: await this.deps.agentControl() }),
      now: this.deps.now(),
      ...this.#budgetHolds(),
      ...(await this.#modelCatalogs()),
    };
  }

  /** The catalogs an apply and the runtime list read, or nothing on a machine wired without them. */
  async #modelCatalogs(): Promise<{ readonly modelCatalogs?: ModelCatalogSources }> {
    const sources = await this.deps.modelCatalogs?.();
    return sources === undefined ? {} : { modelCatalogs: sources };
  }

  /** Each runtime's id by name, from `ids.json`. A machine with none yet has no ids to report. */
  async #runtimeIds(): Promise<Readonly<Record<string, string>>> {
    const ids = await this.deps.ids().catch(shownAsNone);
    return Object.fromEntries(Object.entries(ids?.runtimes ?? {}).map(([name, entry]) => [name, entry.id]));
  }

  /** Each credential's status word, from the credentials surface. A list that fails shows no words. */

  async #credentialStatus(): Promise<CatalogFacts['credentialStatus']> {
    try {
      const list = await this.deps.credentials.list();
      return Object.fromEntries(list.logins.map(login => [login.id, login.status.word]));
    } catch {
      return {};
    }
  }

  // ── Staging ────────────────────────────────────────────────────────────────────────────────────

  async #stage(
    reading: AccountDocumentReading,
    change: AccountChange,
    caller?: ExecutorCaller,
  ): Promise<{ readonly payload: ChangePayload; readonly summary: string }> {
    if (isAccountPlanChange(change)) return await this.#stagePlan(reading, change);
    if (isLoginAccountChange(change)) return await this.#stageLogin(reading, change);
    return change.kind === 'setup.import'
      ? await this.#stageExecutor('setup', change, this.deps.executors?.setup, caller)
      : await this.#stageExecutor('clone', change, this.deps.executors?.clone, caller);
  }

  /** Derive what a change does to the model, or refuse it in a sentence. Writes and plans nothing. */
  async #derive(
    reading: AccountDocumentReading,
    change: AccountPlanChange | LoginRemoval,
  ): Promise<{
    readonly edit: ReturnType<typeof deriveAccountChange>;
    readonly ids: RuntimeIds;
    readonly runtimeFacts: Pick<AccountChangeFacts, 'runningOn' | 'runningByRuntime' | 'runtimeReferences'>;
  }> {
    let ids: RuntimeIds;
    try {
      ids = (await this.deps.ids()) ?? EMPTY_RUNTIME_IDS;
    } catch (error) {
      throw new FleetCatalogRefusal(
        'fleet_change_refused',
        `the runtime ids could not be read: ${errorMessage(error)}`,
      );
    }
    const named = change.kind === 'runtime.rename' || change.kind === 'runtime.remove';
    const runtimeFacts =
      change.kind === 'credential.remove'
        ? await this.#loginRuntimeFacts(reading.model, change.id, ids)
        : named
          ? await this.#runtimeFacts(change.name, ids)
          : {};
    let edit: ReturnType<typeof deriveAccountChange>;
    try {
      edit = deriveAccountChange(reading.model, change, {
        machineName: this.deps.machineName(),
        runningSessions: await this.#runningSessions(),
        settingsBodies: (await this.#bodies(reading.model)).settings ?? {},
        ...(this.deps.kits === undefined ? {} : { kits: this.deps.kits() }),
        ...(reading.derivedRuntimes === undefined ? {} : { derivedRuntimes: reading.derivedRuntimes }),
        ...(reading.derivedProfiles === undefined ? {} : { derivedProfiles: reading.derivedProfiles }),
        ...(reading.pinnedModelOf === undefined ? {} : { pinnedModelOf: reading.pinnedModelOf }),
        ...(await this.#modelCatalogs()),
        ...runtimeFacts,
      });
    } catch (error) {
      throw error instanceof FleetMutationRefusal
        ? new FleetCatalogRefusal('fleet_change_refused', error.message)
        : error;
    }
    return { edit, ids, runtimeFacts };
  }

  async #stagePlan(
    reading: AccountDocumentReading,
    change: AccountPlanChange | LoginRemoval,
  ): Promise<{
    readonly payload: Extract<ChangePayload, { kind: 'apply' }>;
    readonly summary: string;
    readonly model: AccountModel;
  }> {
    const { edit, ids, runtimeFacts } = await this.#derive(reading, change);
    const bodies = await this.#bodies(edit.model, edit.files);
    const layout = this.deps.layout;
    // Read once: the plan is made under these holds and the apply refuses to run under others.
    const held = this.#budgetHolds();
    let plan: FleetModelApplyPlan;
    let preview: FleetApplyPreview;
    try {
      plan = materialiseFleet({
        model: edit.model,
        layout,
        // A rename moves the runtime's id to its new name in this same apply, so its config directory,
        // its sessions and its history stay exactly where they are.
        ids: change.kind === 'runtime.rename' ? renameRuntimeId(ids, change.name, change.to) : ids,
        mint: () => this.deps.mint(),
        generatedAt: new Date(this.deps.now()).toISOString(),
        bodies,
        claudeStatusline: this.deps.claudeStatusline,
        fyCommand: this.deps.fyCommand,
        ...harnessFactsOf(this.deps),
        ...(this.deps.hostCodexHome === undefined ? {} : { hostCodexHome: this.deps.hostCodexHome }),
        ...(await this.#modelCatalogs()),
        ...(await signInFacts(this.deps)),
        acceptsAutoPermissionMode: this.deps.acceptsAutoPermissionMode,
        ...held,
      });
      preview = await this.deps.provisioner.preview(plan);
    } catch (error) {
      throw error instanceof Error ? new FleetCatalogRefusal('fleet_change_refused', errorMessage(error)) : error;
    }
    const rename = change.kind === 'runtime.rename' ? { from: change.name, to: change.to } : undefined;
    const logins = (await this.deps.credentials.list()).logins.map(login => login.id as string);
    const documents: FleetDocumentWrite[] = [...reading.documents(edit.model, rename)];
    for (const file of edit.files) {
      const path = assetPath(layout, file.file);
      documents.push({
        path,
        content: file.content,
        mode: DOCUMENT_MODE,
        expect: await this.deps.documentRevision(path),
      });
    }
    return {
      summary: edit.summary,
      model: edit.model,
      payload: {
        kind: 'apply',
        takesRuntimeOffLogin: takesRuntimeOffItsLogin(reading.model, edit.model, logins),
        plan,
        unreadable: reading.unreadable,
        holds: holdsKey(held.budgetHolds),
        documents,
        consequences: edit.consequences,
        preview: {
          kind: 'apply',
          operations: preview.operations.map(operationSummary),
          documents: documents.map(document => ({
            path: document.path,
            bytes: new TextEncoder().encode(document.content).length,
          })),
          runtimes: await this.#changedRuntimes(reading, edit.model, bodies, textUsers(reading.model, change)),
          ...(runtimeFacts.runningOn === undefined || runtimeFacts.runningOn.length === 0
            ? {}
            : { runningSessions: runtimeFacts.runningOn }),
          ...(edit.orphanedSecrets === undefined ? {} : { orphanedSecrets: edit.orphanedSecrets }),
        },
      },
    };
  }

  /**
   * What a removal or a rename of one runtime needs to know beyond the configuration: every other
   * spelling `ids.json` resolves to a runtime (so a new name never takes one), and the sessions still
   * running on this one, by any spelling a record may carry.
   */
  async #runtimeFacts(
    name: string,
    ids: RuntimeIds,
  ): Promise<Pick<AccountChangeFacts, 'runtimeReferences' | 'runningOn'>> {
    const runtimeReferences: Record<string, string> = {};
    for (const [owner, entry] of Object.entries(ids.runtimes)) {
      runtimeReferences[entry.id] = owner;
      for (const former of entry.formerNames) runtimeReferences[former] = owner;
    }
    const records = await this.deps.sessionRecords?.().catch(() => undefined);
    if (records === undefined) return { runtimeReferences };
    const entry = ids.runtimes[name];
    const runningOn = runningSessionsOn(records, {
      name,
      wrapper: joinPath(this.deps.layout.binDirectory, name),
      ...(entry === undefined ? {} : { id: entry.id, formerNames: entry.formerNames }),
    });
    return { runtimeReferences, runningOn };
  }

  /**
   * What removing a login needs to know about the runtimes on it: the ferrets running on each, by
   * runtime, so the dry run can say how many keep running whichever way each runtime is moved.
   */
  async #loginRuntimeFacts(
    model: AccountModel,
    credential: string,
    ids: RuntimeIds,
  ): Promise<Pick<AccountChangeFacts, 'runningByRuntime' | 'runningOn'>> {
    const byRuntime: Record<string, readonly RunningSession[]> = {};
    for (const name of runtimesUsingCredential(model, credential)) {
      const { runningOn } = await this.#runtimeFacts(name, ids);
      if (runningOn !== undefined) byRuntime[name] = runningOn.map(session => ({ ...session, runtime: name }));
    }
    const all = Object.values(byRuntime).flat();
    return { runningByRuntime: byRuntime, ...(Object.keys(byRuntime).length === 0 ? {} : { runningOn: all }) };
  }

  /**
   * The runtimes this change adds or alters, as it would publish them: every runtime whose catalogue
   * row reads differently afterwards — its own entry, or anything its stack reaches — so an edit to a
   * component names exactly the runtimes it lands on.
   */
  async #changedRuntimes(
    reading: AccountDocumentReading,
    candidate: AccountModel,
    bodies: ReadBodies,
    textUsers: ReadonlySet<string>,
  ): Promise<Extract<AccountChangePreview, { kind: 'apply' }>['runtimes']> {
    const rows = (catalog: RuntimeCatalog): ReadonlyMap<string, string> =>
      new Map(catalog.runtimes.map(runtime => [runtime.name, JSON.stringify(runtime)]));
    const before = rows(runtimeCatalog(reading.model, await this.#facts(reading)));
    const after = runtimeCatalog(candidate, await this.#facts({ ...reading, model: candidate }, bodies));
    return after.runtimes
      .filter(runtime => textUsers.has(runtime.name) || before.get(runtime.name) !== JSON.stringify(runtime))
      .map(runtime => ({ name: runtime.name, harness: runtime.harness, launch: runtime.launch }));
  }

  /**
   * One login changed: every `credential.*` goes to Logins, which derives the login file, previews it and holds it
   * (`loginChanges.stage`); Runtimes stages nothing of its own for it. Two things stay here because the runtimes
   * are Runtimes': a login a runtime still uses is refused FIRST (C10, today's sentence, no Logins call; Logins asks
   * Runtimes the same question itself through `logins.used-by`), and a removal that moves or removes runtimes carries
   * that move as `before`, applied ahead of the removal, naming those runtimes to Logins so it does not count them. A
   * Logins refusal is surfaced word for word, or, once the move has landed, with what landed said first.
   */
  async #stageLogin(
    reading: AccountDocumentReading,
    change: LoginAccountChange,
  ): Promise<{ readonly payload: ChangePayload; readonly summary: string }> {
    const before = change.kind === 'credential.remove' ? await this.#stageRemovalRuntimes(reading, change) : undefined;
    // The runtimes this removal moves or removes come off the login BEFORE Logins removes it, so Logins must not count them.
    const usersMovedFirst = before === undefined ? undefined : runtimesUsingCredential(reading.model, change.id);
    const view = await this.#withLogins(
      async () =>
        await this.deps.loginChanges.stage(
          loginChangeOf(change),
          usersMovedFirst === undefined ? undefined : { usersMovedFirst },
        ),
    );
    const preview = await this.#loginPreview(reading, change, view, before);
    return {
      summary: view.summary,
      payload: {
        kind: 'login',
        loginChangeId: view.id,
        addsSecretReferences: view.addsSecretReferences === true,
        summary: view.summary,
        ...(before === undefined ? {} : { before: before.payload }),
        preview,
        consequences: [...(before?.payload.consequences ?? []), ...view.consequences],
      },
    };
  }

  /**
   * What a removal needs of the RUNTIMES on the login, before Logins is asked. A runtime still on it with nowhere to
   * go refuses here, in today's sentence, and Logins is never called. With runtimes to move or remove, the plan that
   * does it is staged; with none, there is nothing to apply first.
   */
  async #stageRemovalRuntimes(reading: AccountDocumentReading, change: LoginRemoval) {
    const moves =
      Object.keys(change.switchRuntimes ?? {}).length > 0 ||
      (change.removeRuntimes?.length ?? 0) > 0 ||
      change.defaultRuntime !== undefined;
    if (moves) {
      await this.#refuseUnusableTargets(change);
      return await this.#stagePlan(reading, change);
    }
    await this.#derive(reading, change);
    return undefined;
  }

  /**
   * A runtime moved to a login that is switched off or needs a sign-in would launch with nothing to run on, so the
   * move is refused, in a sentence, before anything is written. A login this list cannot show is left to the plan.
   */
  async #refuseUnusableTargets(change: LoginRemoval): Promise<void> {
    const targets = [...new Set(Object.values(change.switchRuntimes ?? {}))];
    if (targets.length === 0) return;
    const logins = (await this.deps.credentials.list()).logins;
    const from = logins.find(candidate => candidate.id === change.id);
    for (const to of targets) {
      const login = logins.find(candidate => candidate.id === to);
      if (login === undefined) continue;
      // The same kind: both sign-ins, or both keys made from the same preset. Another company's list of models can differ.
      const keys = [from, login].filter(each => each?.store === 'environment');
      const presets = keys.map(each => each?.environment?.preset?.id);
      const sameKind =
        from === undefined ||
        keys.length === 0 ||
        (keys.length === 2 && presets[0] !== undefined && presets[0] === presets[1]);
      if (!sameKind) {
        throw new FleetCatalogRefusal(
          'fleet_change_refused',
          `login ${to} is from another company, so its models can differ. Pick a login of the same kind, or remove the runtime with this one.`,
        );
      }
      if (login.disabled !== undefined) {
        throw new FleetCatalogRefusal(
          'fleet_change_refused',
          `login ${to} is switched off. Pick a login that is on, or switch it on first.`,
        );
      }
      if (keyRefused(login)) {
        throw new FleetCatalogRefusal(
          'fleet_change_refused',
          `the company refused the key of login ${to}. Give it a new key first, or pick another login.`,
        );
      }
      if (login.status.word === 'needs_sign_in') {
        throw new FleetCatalogRefusal(
          'fleet_change_refused',
          `login ${to} needs a sign-in. Sign it in first, or pick a login that is ready.`,
        );
      }
    }
  }

  /** The catalogue rows of the runtimes on the login, read from the model as the change leaves it (a switch-off shows as blocked). */
  async #runtimesAfter(reading: AccountDocumentReading, change: LoginAccountChange) {
    const onIt = new Set(runtimesUsingCredential(reading.model, change.id));
    const candidate = modelAfterLoginChange(reading.model, loginChangeOf(change));
    return runtimeCatalog(candidate, await this.#facts({ ...reading, model: candidate })).runtimes.filter(runtime =>
      onIt.has(runtime.name),
    );
  }

  /** The preview in this surface's own shapes: a sign-out's, or an apply's with the runtimes this lands on. */
  async #loginPreview(
    reading: AccountDocumentReading,
    change: LoginAccountChange,
    view: LoginChangeView,
    before: { readonly payload: Extract<ChangePayload, { kind: 'apply' }> } | undefined,
  ): Promise<Extract<AccountChangePreview, { kind: 'apply' | 'sign-out' }>> {
    if (change.kind === 'credential.signout') {
      const login = (await this.deps.credentials.list()).logins.find(candidate => candidate.id === change.id);
      return {
        kind: 'sign-out',
        credential: change.id,
        runtimesAffected: login?.signOut.available === true ? login.signOut.runtimesAffected : 0,
        signsOutTerminal: login?.signOut.available === true ? login.signOut.signsOutTerminal : false,
      };
    }
    const orphanedSecrets = view.orphanedSecrets === undefined ? {} : { orphanedSecrets: view.orphanedSecrets };
    if (before !== undefined) return { ...before.payload.preview, ...orphanedSecrets };
    const onIt = new Set(runtimesUsingCredential(reading.model, change.id));
    const rows =
      onIt.size === 0 || change.kind === 'credential.add' || change.kind === 'credential.remove'
        ? []
        : await this.#runtimesAfter(reading, change);
    return {
      kind: 'apply',
      operations: [],
      documents: [],
      runtimes: rows.map(runtime => ({
        name: runtime.name,
        harness: runtime.harness,
        launch: runtime.launch,
      })),
      ...orphanedSecrets,
    };
  }

  /** Run a call into Logins' changes, its refusal carried over with the sentence unchanged. */
  async #withLogins<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof LoginChangeError) throw new FleetCatalogRefusal(REFUSAL_CODES[error.code], error.message);
      throw error;
    }
  }

  /**
   * Apply a staged login change: a removal's runtimes first (nothing of Logins is touched if they do not land), then
   * exactly the change Logins held. A change that lands re-publishes the runtimes, so a wrapper follows the login it
   * runs on.
   */
  async #executeLogin(
    record: { readonly mutation: AccountChange; readonly revision: string },
    payload: Extract<ChangePayload, { kind: 'login' }>,
  ): Promise<AccountChangeOutcome> {
    let movedApply: ApplyOutcome | undefined;
    if (payload.before !== undefined) {
      const moved = await this.#execute({
        payload: payload.before,
        mutation: record.mutation,
        revision: record.revision,
      });
      if (moved.outcome === 'applied') {
        if (!COMMITTED.has(moved.apply.outcome)) return moved;
        movedApply = moved.apply;
      }
    }
    let result: Awaited<ReturnType<LoginChangesApi['apply']>>;
    try {
      result = await this.#withLogins(async () => await this.deps.loginChanges.apply(payload.loginChangeId));
    } catch (error) {
      // The runtimes' move is committed and is not undone (the safe order: no runtime points at a missing login). Say so,
      // rather than a bare "review it again" that reads as if nothing happened.
      if (movedApply !== undefined && record.mutation.kind === 'credential.remove') {
        // The held Logins change carried the runtimes this move already took off the login; it must not stay applicable.
        await this.deps.loginChanges.discard(payload.loginChangeId).catch(() => undefined);
        // Only Logins' own sentences are repeated. Anything else a lower layer threw is not: a fixed reason, and the
        // cause (its kind, never its text) goes to the log.
        const refused = error instanceof FleetCatalogRefusal;
        if (!refused) {
          this.deps.warn?.('Logins could not finish removing a login after its runtimes moved', {
            login: record.mutation.id,
            cause: error instanceof Error ? error.name : 'unknown',
          });
        }
        const reason = refused ? error.message : LOGINS_COULD_NOT_FINISH;
        throw new FleetCatalogRefusal(
          'fleet_change_failed',
          `${movedSentence(record.mutation)}, but login ${record.mutation.id} was not removed: ${reason.replace(/[.\s]+$/u, '')}. Remove it again.`,
        );
      }
      throw error;
    }
    const moved = movedApply === undefined ? {} : { moved: movedApply };
    const summary = { summary: payload.summary };
    if (result.outcome === 'signed-out') return { outcome: 'signed-out', credential: result.login };
    if (result.outcome === 'sign-out-failed') {
      return { outcome: 'sign-out-failed', reason: result.reason, credential: result.login };
    }
    if (result.outcome === 'held') {
      return { outcome: 'login-changed', result: 'held', sentences: result.sentences, ...summary, ...moved };
    }
    try {
      await this.#republish();
    } catch (error) {
      // Two sentences, each saying one true thing: the login change is saved, and the republish (whose own reason may
      // say "nothing was changed", which is about the republish alone) did not finish.
      const refused = error instanceof FleetCatalogRefusal && error.code === 'fleet_change_refused';
      const reason = errorMessage(error).replace(/[.\s]+$/u, '');
      throw new FleetCatalogRefusal(
        'fleet_change_failed',
        `the login change is saved. Republishing the runtimes ${refused ? 'was refused' : 'failed'}${reason === '' ? '' : `: ${reason}`}. Fix that, then apply any change to publish the runtimes again.`,
      );
    }
    return { outcome: 'login-changed', result: 'applied', ...summary, ...moved };
  }

  async #stageExecutor<Change extends SetupChange | CloneChange>(
    executor: 'setup' | 'clone',
    change: Change,
    port: AccountChangeExecutor<Change> | undefined,
    caller?: ExecutorCaller,
  ): Promise<{ readonly payload: ChangePayload; readonly summary: string }> {
    const what = executor === 'setup' ? 'Importing a setup' : 'Cloning another machine';
    if (port === undefined) {
      throw new FleetCatalogRefusal('fleet_change_refused', `${what} is not available on this machine yet.`);
    }
    const description = await port.describe(change, caller);
    return {
      summary: executor === 'setup' ? 'Import this machine’s setup' : 'Clone another machine’s setup',
      payload: {
        kind: 'executor',
        consequences: [],
        preview: { kind: 'executor', executor, description },
        run: async applying => await port.execute(change, applying),
      },
    };
  }

  // ── Applying ───────────────────────────────────────────────────────────────────────────────────

  /** Refuse a change whose configuration moved since it was reviewed. */
  /** Refuses a change whose configuration moved since it was reviewed; otherwise answers the model
   *  AS IT IS RIGHT NOW, so `apply` never judges the fresh-step-up rule against a stale one. */
  async #assertCurrent(record: Pick<ChangeRecord, 'revision'>): Promise<AccountModel> {
    const reading = await this.#read(true);
    if (reading.revision !== record.revision) {
      throw new FleetCatalogRefusal(
        'fleet_change_stale',
        'the fleet configuration changed on this machine after this change was previewed; review it again',
      );
    }
    return reading.model;
  }

  async #execute(
    record: {
      readonly payload: ChangePayload;
      readonly mutation: AccountChange;
      /** The revision of the reading the change was staged from. */
      readonly revision: string;
    },
    caller?: ExecutorCaller,
  ): Promise<AccountChangeOutcome> {
    const payload = record.payload;
    if (payload.kind === 'apply') {
      // Refused here, ahead of ANY write, so a sentence that says "nothing was changed" is true: nothing has been written.
      await this.#refuseBeforeWriting(payload, record.revision);
      await this.#preflight();
      // Under the apply section the holds are read again: a pause that arrived since the preview is not in the plan.
      if (holdsKey(this.deps.budgetHolds?.()) !== payload.holds) {
        throw new FleetCatalogRefusal(
          'fleet_change_stale',
          'a login’s spend budget changed after this change was previewed; review it again',
        );
      }
      let written = false;
      try {
        // The documents are the source of truth, so they land first; a plan that then fails is republished from them.
        await this.deps.configWriter.write(payload.documents);
        written = payload.documents.length > 0;
        const result = await this.deps.provisioner.apply(payload.plan, []);
        this.#skipped = skippedWithinRuntimes(result.skipped, payload.plan.manifest.accounts);
        this.#homeLines = homeLinesOfRuntimes(result.homeLines, payload.plan.manifest.accounts, this.#homeLines);
        if (record.mutation.kind === 'runtime.rename') await this.#renameSessions(record.mutation);
        return { outcome: 'applied', apply: { outcome: 'committed', result: applyResultSummary(result) } };
      } catch (error) {
        if (error instanceof FleetApplyFailureError) {
          const { failure } = error;
          if (failure.kind === 'history-failed-after-commit')
            this.#skipped = skippedWithinRuntimes(failure.committed.skipped, failure.committed.manifest.accounts);
          // The documents landed before the plan and a rollback does not undo them: the outcome names them.
          return {
            outcome: 'applied',
            apply: applyFailureSummary(error, written ? payload.documents.map(document => document.path) : []),
          };
        }
        // A failure after the documents landed must say they are on disk: they are not rolled back with the fleet.
        throw new FleetCatalogRefusal(
          'fleet_change_failed',
          written
            ? failedApplySentence(
                error,
                payload.documents.map(document => document.path),
              )
            : errorMessage(error),
        );
      }
    }
    if (payload.kind === 'login') return await this.#executeLogin(record, payload);
    await this.#preflight();
    return { outcome: 'executed', executor: payload.preview.executor, summary: await payload.run(caller) };
  }

  /**
   * The last look before a plan writes anything. The plan answers for ITSELF: it is refused when the reading it was made
   * from held a stand-in, and the configuration is read again, once, and refused when THAT reading holds a stand-in or is
   * not the reading the plan was made from (the owners' components changed, or a provider failed or recovered, since it
   * was reviewed: propose it again). Judged on this one reading, never on a list shared with other reads, so a read made
   * by someone else in between cannot clear it.
   */
  async #refuseBeforeWriting(
    payload: Extract<ChangePayload, { kind: 'apply' }>,
    plannedRevision: string,
  ): Promise<void> {
    if (payload.unreadable.length > 0)
      throw new FleetCatalogRefusal('fleet_change_refused', unreadableSentence(payload.unreadable));
    const now = await this.#read(true);
    if (now.unreadable.length > 0)
      throw new FleetCatalogRefusal('fleet_change_refused', unreadableSentence(now.unreadable));
    if (now.revision !== plannedRevision)
      throw new FleetCatalogRefusal(
        'fleet_change_stale',
        'the fleet configuration changed on this machine after this change was previewed; review it again (nothing was changed)',
      );
  }

  /** The deps' preflight as a refusal in a sentence. */
  async #preflight(): Promise<void> {
    try {
      await this.deps.preflight?.();
    } catch (error) {
      throw new FleetCatalogRefusal('fleet_change_refused', errorMessage(error));
    }
  }

  /**
   * Re-point the session records on a renamed runtime, once the rename is on disk. Best effort, and
   * never a reason to report the rename as failed: a record left on the old name still resolves
   * through `ids.json`, and the next rename or restart finds it the same way.
   */
  async #renameSessions(change: Extract<AccountChange, { kind: 'runtime.rename' }>): Promise<void> {
    const bin = this.deps.layout.binDirectory;
    await this.deps
      .renameSessions?.({
        from: change.name,
        to: change.to,
        fromWrapper: joinPath(bin, change.name),
        toWrapper: joinPath(bin, change.to),
      })
      .catch(() => 0);
  }

  // ── Views ──────────────────────────────────────────────────────────────────────────────────────

  #proposals<T>(work: () => T): T {
    try {
      return work();
    } catch (error) {
      throw error instanceof FleetProposalRefusal
        ? new FleetCatalogRefusal(PROPOSAL_CODES[error.problem], error.message, error.extra)
        : error;
    }
  }

  #view(record: ChangeRecord): AccountChangeView {
    const view = redactProposal(record, payload => payload);
    return {
      id: view.id,
      revision: view.revision,
      change: stagedChange(view.mutation),
      summary: view.summary,
      consequences: [...view.preview.consequences],
      expiresAt: view.expiresAt,
      state: view.state,
      preview: view.preview.preview,
    };
  }
}

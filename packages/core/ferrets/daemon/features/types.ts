import type { LineageStore } from '../lib/registry/lineage-store.ts';
import type { CallContext, FerretId, RouteHandler, SocketAccept, StateFileDef } from '@ferretry/kernel/contract';
import type { DaemonContext, DoctorRun, ToolHandler } from '@ferretry/kernel/manifest';
import type {
  FerretChangedPayload,
  FerretIngestEvidence,
  FerretsApi,
  FerretSummary,
  FerretWaitFiles,
  Runner,
  RunnerLook,
} from '../../contract/index.ts';
import type { FerretRuntimeControl } from '../lib/session/runtime-control/index.ts';
import type manifest from '../../manifest.ts';
import type { RunnerSessionGit } from '../adapters/session/filesystem/index.ts';
import type { SessionFilesystem } from '../lib/session/filesystem/index.ts';
import type { HarnessTranscript } from '../adapters/session/live/harness-transcript.ts';
import type { DaemonStorage } from '../adapters/storage/session-storage.ts';
import type { HistoryEventSource } from '../modules/fleet-events.ts';
import type { BuiltMoves } from '../moves.ts';
import type { BuiltWorktrees } from '../modules/worktrees.ts';
import type { SessionFiles } from '../modules/session-files.ts';
import type { AgentPinService } from '../lib/agent-pins/index.ts';
import type { FerretTagService } from '../lib/ferret-tags/index.ts';
import type { OutdatedMark } from '../lib/fleet-list/outdated-mark.ts';
import type { BootPassGate } from '../lib/session/auto-resume/boot-gate.ts';
import type { FerretLaunchLeases } from '../lib/ferrets/launch-leases.ts';
import type { LaunchStepRegistrar } from '../lib/ferrets/launch-steps.ts';
import type { FerretsService } from '../lib/ferrets/service.ts';
import type { ReservationStore } from '../lib/ferrets/reservations.ts';
import type { StartGate } from '../lib/ferrets/start-gate.ts';
import type { StartLine } from '../lib/ferrets/start-line.ts';
import type { LaunchPartSource, OutdatedReason } from '../../contract/index.ts';
import type { FerretRegistry } from '../lib/registry/registry.ts';
import type { StateHomeLaunchReach } from '../lib/route-security/state-home.ts';
import type { RelocationFence } from './relocation-source.feature.ts';

/**
 * A Ferrets FEATURE: one file under `daemon/features/`, one default export, nothing else to edit. The generator
 * (`scripts/gen/registries.ts`) lists every file in this folder into `daemon/generated/features.ts`, and `build()` in
 * `daemon/index.ts` registers them all, so a feature that adds a route, a socket, a job or a piece of the Ferrets port
 * adds ONE file and touches no composition root.
 */
export interface FerretsFeature {
  /** What this feature is called in a wiring fault (a duplicate route, a feature that throws). Unique. */
  readonly id: string;
  /**
   * Builds the feature from the shared composition and returns what it serves. Jobs are added here through
   * `f.kernel.jobs.add`, subscriptions through `f.kernel`; nothing runs before the daemon serves except what a job does.
   */
  readonly register: (f: FerretsContext) => FeatureContribution | undefined;
}

/** What one feature serves. Route and socket keys are the manifest's; two features serving one key is a wiring fault. */
export interface FeatureContribution {
  readonly routes?: Readonly<Record<string, RouteHandler>>;
  readonly sockets?: Readonly<Record<string, SocketAccept>>;
  /** Members this feature adds to the Ferrets port every needer is handed (a read it owns). */
  readonly port?: Partial<FerretsApi>;
}

/**
 * Values a feature needs from one that registers beside it, or from the service the composition builds before any
 * feature runs. The composition (`index.ts`) assigns what it owns; a feature assigns what it builds. Read at the moment
 * of use, never at registration (the service's ports call them lazily).
 */
export interface LateBindings {
  /** Releases a stopped or removed ferret's draft boundary and pending readers (the events feature). */
  forgetReplyDraft?: (ferret: FerretId) => void;
  /** The over-without-done judge's inputs: a turn's end, a sign a turn began (the over-without-done feature). */
  over?: Pick<import('../lib/over/service.ts').OverService, 'turnEnded' | 'turnBegan'>;
  /** The dones kept until their turn is over (the done-said feature). */
  doneSaid?: Pick<import('../lib/done-said/service.ts').DoneSaidService, 'keep' | 'takeBack' | 'turnEnded'>;
  /** Retires a ferret whose kept done still stands when it is asked inside the ferret's queue (the signals feature). */
  finishDone?: import('../lib/done-said/service.ts').DoneSaidPorts['finish'];
  /** Shows on the ferret that its done stands, or takes that away (the signals feature). */
  showDone?: (ferret: FerretId, stands: boolean) => Promise<void>;
  /** What a ferret's pane shows now, for a look that ends or asks something (the over-without-done feature). */
  screenOf?: (ferret: FerretId) => Promise<import('../lib/over/judge.ts').ScreenFact>;
  /** Brings a ferret's next turn-watch look forward (the turn-watch feature). */
  wakeTurnWatch?: (ferret: FerretId) => void;
  /** Hands each pane look of the turn watch to that ferret's tail: the same look the turn uses, never a second capture (the composition, which owns the tails). */
  tailLook?: (ferret: FerretId, look: RunnerLook) => void;
  /** The process that runs a ferret's harness now, from the harness seam (the composition, which owns the service): the Tail's process proof reads it on both sides of a fence. */
  processIdentity?: (ferret: FerretId) => Promise<string | undefined>;
  /** Opens once the auto-resume boot pass has closed its recorder; the turn watch's vanished-pane observers wait on it. */
  bootPass?: BootPassGate;
  /** Gate revoked this linked host (the remote-machines feature). */
  hostRevoked?: (host: string) => Promise<void>;
  /** The link chip over the fleet list and view (the remote-machines feature). */
  linkMarks?: OutdatedMark;
  /** The same chip answered at once, for the rows Device Sync sends (the remote-machines feature). */
  linkMark?: (summary: FerretSummary) => FerretSummary;
  /** The managed worktrees (the worktrees feature). */
  worktrees?: BuiltWorktrees;
  /** The moves and forks (the moves feature). */
  moves?: BuiltMoves;
  /** The ferrets whose start is waiting for the machine (the start-queue feature): a boot pass and a replayed start leave them alone. */
  startLine?: StartLine;
  /** The runtime control of a running ferret (the runtime-control feature): the settings feature changes a ferret through it. */
  runtimeControl?: FerretRuntimeControl;
  /** Keeps a level set by hand in a ferret's pane (the runtime-control feature), told by each look of the turn watch. */
  effortSet?: NonNullable<import('../modules/turn-watch.ts').TurnWatchDeps['effortSet']>;
  /** When a model was last picked in Ferretry on this running ferret, in this daemon's life (the runtime-control feature). */
  modelPickedAt?: (ferret: string) => string | undefined;
  /** A ferret's state changed or it stopped (the ferret-settings feature: a turn that ended applies what was queued for it). */
  ferretChanged?: (payload: FerretChangedPayload) => void;
  /** The `ferret_settings` tool (the ferret-settings feature). */
  settingsTool?: ToolHandler;
  /** Ferretry's own pkill and killall as a launch part every ferret gets (the own-kill feature). */
  ownKill?: LaunchPartSource;
  /** The `own-kill` doctor row, set by the feature of that name. */
  ownKillDoctor?: DoctorRun;
}

type Daemon = DaemonContext<typeof manifest>;
type WaitDocument = typeof FerretWaitFiles extends StateFileDef<string, infer Shape> ? Shape : never;

/** The shared composition every feature registers against: what `index.ts` builds once, in one place. */
export interface FerretsContext {
  readonly relocations: RelocationFence;
  /** The context the kernel handed Ferrets' `build` (a feature that composes another module's `needs` takes it whole). */
  readonly daemon: Daemon;
  readonly kernel: Daemon['kernel'];
  readonly hooks: Daemon['hooks'];
  readonly needs: Daemon['needs'];
  readonly log: ReturnType<Daemon['kernel']['log']['child']>;
  /** The runner a ferret is on, from its record (`FerretRecord.runner`); `undefined` while that runner's plugin is off. */
  readonly runnerOf: (ferret: FerretId) => Runner | undefined;
  readonly registry: FerretRegistry;
  readonly service: FerretsService;
  /** Every start that carries a request id goes through this gate (reserved, one at a time, a replay adopts). */
  readonly startGate: StartGate;
  /** The durable reservations behind the gate (the recovery read asks them). */
  readonly reservations: ReservationStore;
  /** The session store (documents, config, state, archive) and the ferret's private session files. */
  readonly sessionStore: DaemonStorage;
  readonly sessionFiles: SessionFiles;
  /** Adds to what every launch asks (a pane variable each), at registration only: sealed once the features have run. */
  readonly launch: LaunchStepRegistrar;
  /** The conversation leases every launch claims through (absent in a unit fixture). */
  readonly leases?: FerretLaunchLeases;
  /** Resolves once the held records and tokens are loaded. */
  readonly ready: () => Promise<void>;
  /** Settles once the session store's archive is loaded (it may reject: a load that failed). */
  readonly storeLoaded: Promise<unknown>;
  /** Resolves once the archive is read or has failed to load (a load that failed holds no archived name). */
  readonly archiveRead: () => Promise<void>;
  /** The callsigns and names the fleet holds: its records and the archived sessions. */
  readonly heldClaims: () => ReturnType<FerretRegistry['nameClaims']>;
  /** Appends one event to a ferret's `history.jsonl` and publishes it on the journal stream. */
  readonly appendHistory: (ferret: FerretId, type: string, data: Readonly<Record<string, unknown>>) => Promise<void>;
  readonly eventSource: HistoryEventSource;
  /** The owner's sidebar pins, and the clock their records and each ferret's notes share. */
  readonly agentPins: AgentPinService;
  /** The tags of every ferret, and who set each. */
  readonly ferretTags: FerretTagService;
  readonly pinClock: { readonly now: () => string };
  /** The transcript through the harness that wrote it (the turn fold and both stream sources read it). */
  readonly transcripts: HarnessTranscript;
  /** The current conversation-log head, captured before a live draft is sampled. */
  readonly tailHead?: (ferret: FerretId) => import('../../contract/index.ts').TailVersion | undefined;
  /** The registry edge the state document's lifecycle status follows, and the ended ferret's environment file removal. */
  readonly followStatus: (ferret: FerretId, state: FerretSummary['state'], cause: 'lifecycle' | 'reconcile') => void;
  readonly removeEnvironment: (ferret: FerretId) => void;
  /** What Ferretry typed into each ferret's pane lately (memory only): the proof of whose file a new conversation is. */
  readonly typedTexts: import('../lib/ferrets/typed-texts.ts').TypedTexts;
  /** A ferret's `waiting.json`, or an empty one: what it declared, the time credited for it, and when it finished. */
  readonly parkedFile: (ferret: FerretId) => Promise<WaitDocument>;
  /** The file browser's service for one ferret (it pins that ferret's `work` root), and the Git it runs through. */
  readonly sessionFilesystemOf: (ferret: string) => SessionFilesystem;
  readonly sessionGit: RunnerSessionGit;
  /** The model a ferret is really running, and what its documents say that the insights index needs. */
  readonly displayModelOf: (ferret: FerretId) => Promise<string | undefined>;
  readonly ingestEvidenceOf: (ferret: FerretId) => Promise<FerretIngestEvidence | undefined>;
  /** Tells Device Sync a ferret's row changed with no registry change behind it (a machine's link going down or coming back). */
  readonly linkChanged: (ferret: FerretId) => void;
  /** What a launch now would tell a running ferret, against what its own launch told it. */
  readonly outdated: {
    readonly reasons: (ferret: FerretId) => Promise<readonly OutdatedReason[]>;
    readonly marks: OutdatedMark;
  };
  /** The lineage index's durable half: the archive pass reads the ferrets that are due from it by end time. */
  readonly lineageStore: Pick<LineageStore, 'due' | 'dueDelete'>;
  /** Commits every pending lineage change to the index's database; whether it is all committed. */
  readonly lineageFlush: () => Promise<boolean>;
  /** A write to an archived ferret brings its record back first (a no-op for a held one or for a read method). */
  readonly reviveForWrite: (ferret: FerretId, method: string) => Promise<void>;
  /** The ferret an id or a name addresses, or none. */
  readonly resolveFerret: (reference: string) => FerretId | undefined;
  /** The ferret a path names (`:ferretId`): an id or a name; refuses with 400, 404 or 409. */
  readonly pathFerret: (call: CallContext) => Promise<FerretId>;
  /** A ferret may stop, resume or rename itself and its helpers; a person any ferret. */
  readonly mayAct: (call: CallContext, target: FerretId) => void;
  /** An agent reaches only its own ferret and its helpers'; a person is unaffected. */
  readonly agentMayReach: (call: CallContext, target: FerretId) => void;
  /** The request body as JSON (`{}` when empty; 400 `invalid_json` otherwise). */
  readonly parseJson: (text: string) => unknown;
  readonly body: (call: CallContext) => Promise<unknown>;
  /** The state-home fence a launch folder is judged by, and the folders a governed device may launch in. */
  readonly stateHomeReach: StateHomeLaunchReach;
  readonly knownLaunchRoots: () => Promise<readonly string[]>;
  /** Wakes the views of the ferret list: a change the registry does not carry (a pin) says so. */
  readonly publishChanged: (ferret: string) => void;
  /** Whether the archive took this ferret out of the live set; brings an archived ferret back. */
  readonly isArchived: (ferret: string) => boolean;
  readonly reviveArchived: (ferret: string) => Promise<void>;
  /** An archived ferret's summary, read by id from its own documents (a read: it does not bring it back). */
  readonly archivedSummary: (ferret: FerretId) => Promise<FerretSummary | undefined>;
  readonly late: LateBindings;
}

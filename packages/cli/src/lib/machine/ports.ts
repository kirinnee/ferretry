/**
 * What the `machine` verbs need, behind ports so the pure rules and the terminal flow are tested without a daemon.
 * Moved from today's `fleet/account-ports.ts`, narrowed to what the machine verbs use.
 *
 * EVERY WRITE GOES THROUGH THE DAEMON. This terminal never edits a configuration file: it names one change, the daemon
 * derives the next setup and previews it, and a second explicit call applies exactly what was previewed. That is the
 * same reviewed path the app takes, so the two can never describe one change differently.
 */
import type {
  AccountChange,
  AccountChangeOutcome,
  AccountChangeView,
  CloneBundle,
  CloneReview,
  CloneReviewRequest,
  AgentControl,
  MachineView,
  SetupScan,
  ToolInstallResult,
} from '@ferretry/plugin-runtimes/contract';

/** A tool this machine knows, as the runtimes contract spells it. */
export type MachineHarness = MachineView['tools'][number]['harness'];

/** The command shown for one harness before the person confirmed. */
export interface ToolShown {
  readonly harness: MachineHarness;
  readonly command: string;
}

/** What saving one agent-control switch came to (the daemon's own answer: the version in effect, never the file's text). */
export interface AgentControlSaved {
  readonly outcome: 'applied' | 'held';
  /** Every switch IN EFFECT afterwards. */
  readonly agentControl: AgentControl;
  /** What still waits in `limits.yaml` for the owner (sentences; never a value). */
  readonly waiting: readonly string[];
  /** What this save took out of a waiting change because it named the same switch. */
  readonly replaced: readonly string[];
  /** `limits.yaml` has a problem: nothing newer than its last good version is in effect. */
  readonly problem: boolean;
}

export interface IMachineGateway {
  machine(): Promise<MachineView>;
  stage(change: AccountChange): Promise<AccountChangeView>;
  apply(changeId: string): Promise<AccountChangeOutcome>;
  scan(): Promise<SetupScan>;
  /** `shown` is the command the person was shown for each harness; the daemon refuses one that has since changed. */
  installTools(harnesses: readonly MachineHarness[], shown: readonly ToolShown[]): Promise<ToolInstallResult>;
  exportBundle(): Promise<CloneBundle>;
  reviewClone(request: CloneReviewRequest): Promise<CloneReview>;
  /** Whether a record of that source existed. */
  forgetCloneSource(source: string): Promise<boolean>;
  /**
   * Sets one "What agents may control" switch with Ferrets' own route (`PATCH /v1/ferrets/agent-control`): only that switch
   * is sent, never the file's text, so a change that waits in `limits.yaml` is neither put into effect nor discarded.
   * `held`: the person's own widening waits for the owner. The answer carries the switches IN EFFECT afterwards.
   */
  setAgentControl(field: keyof AgentControl, on: boolean): Promise<AgentControlSaved>;
  /**
   * What waits in a file, from `GET /v1/config/status`: the sentences (`changes`: WHAT would loosen). `undefined` when
   * nothing waits or the daemon could not be asked.
   */
  waiting(path: string): Promise<WaitingChange | undefined>;
  /** Agenda mode for new ferrets as `agenda.yaml` says now (the Agenda plugin's file); `null` when it does not parse. */
  agendaMode(): Promise<boolean | null>;
  /** Sets agenda mode where it lives, `agendaMode` in `agenda.yaml`. Never a loosening, so it applies at once. */
  setAgendaMode(on: boolean): Promise<MachineFileEdit>;
}

/** What an edit of one owner's file came to; only `applied` is in effect. */
export type MachineFileEdit = 'applied' | 'held' | 'broken';

/** The slice of the terminal these verbs print through. */
interface IMachineOutput {
  /** Something worked. */
  success(message: string): void;
  /** stdout exactly as given: a report, or JSON for a script. */
  report(message: string): void;
  warn(message: string): void;
  error(message: string): void;
  setExitCode(code: number): void;
}

/** Asking a person something. Never used off a terminal. */
interface IMachinePrompt {
  ask(message: string): Promise<string>;
}

/** Everything a machine verb needs, built once per call. */
export interface MachineDeps {
  readonly gateway: IMachineGateway;
  readonly out: IMachineOutput;
  readonly prompt: IMachinePrompt;
  /** Whether anybody is at a terminal to answer. */
  readonly interactive: boolean;
  /** A local file's text; throws when it cannot be read. */
  readonly readText: (path: string) => Promise<string>;
  /** The shipped command name, so every hint names a command that exists. */
  readonly binaryName: string;
}

/** The flags every write shares. */
export interface MachineWriteOptions {
  /** Show the preview and change nothing. */
  readonly dryRun?: boolean;
  /** Skip the question a destructive change asks, for a script. */
  readonly yes?: boolean;
  readonly json?: boolean;
}

/** A refusal these verbs report in plain words, with a non-zero exit. */
/** What waits in one file: what would loosen. */
export interface WaitingChange {
  readonly changes: readonly string[];
}

export class MachineCommandError extends Error {
  override readonly name = 'MachineCommandError';
}

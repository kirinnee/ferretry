import type { AutoResumeDecideInput } from '@ferretry/core-ferrets/contract';
import type { HookDecision, RouteHandler } from '@ferretry/kernel/contract';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type { FerretsApi, JobKeeperSource } from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { ProjectsApi } from '@ferretry/plugin-projects/contract';
import type { PullsApi } from '@ferretry/plugin-pulls/contract';
import type { BoardApi } from '@ferretry/plugin-board/contract';
import type { TidyApi } from '@ferretry/plugin-tidy/contract';
import type { SelfWatchRead } from './lib/sweep-silence.ts';
import type { BrowsersApi } from '@ferretry/plugin-browsers/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import type { McpApi } from '@ferretry/plugin-mcp/contract';
import type { RuntimesApi } from '@ferretry/plugin-runtimes/contract';
import type { TerminalsApi } from '@ferretry/plugin-terminals/contract';
import type { LoginFactsApi, OwnerHoldApi, UsageHeadroomApi } from '../contract/others.ts';
import type { DialogRuleProvision } from './dialog-rules-source.ts';
import type { DialogLearnAnswer, DialogLearnRequest, DialogRulesView } from '../contract/dialog-rules.ts';
import type { HostLoad } from './lib/sus.ts';
import type { WardenSaveOptions } from './lib/save-options.ts';
import type { WardenSweepService } from './lib/sweep.ts';
import type { WardenReadScope } from './lib/ferret-view.ts';
import type { WardenDecisions } from './lib/decisions.ts';
import type { StopLadderService } from './lib/stop-ladder-service.ts';
import type {
  WardenAgendaView,
  WardenInvestigateView,
  WardenRunView,
  WardenStatusView,
  WardenVerdict,
} from './lib/protocol.ts';

/** What the warden needs of the rest of the daemon: ports it was handed, and the optional Usage and Board. */
export interface WardenHost {
  readonly tidy?: () => Pick<TidyApi, 'trashMergedWorktree' | 'trashReady'> | undefined;
  /** Routes the features add while they register (`contributeRoutes`); the daemon index serves them beside its own. */
  readonly routes?: Record<string, RouteHandler>;
  /** Called by the daemon index when a launch is announced for a ferret (`ferret.changed`); a feature adds its own. */
  readonly launchListeners?: ((ferret: string, left: boolean) => void)[];
  /** Called by the daemon index when MCP says running ferrets cannot call a server (`mcp.ferrets-behind`); a feature adds its own. */
  readonly behindListeners?: ((event: import('./lib/mcp-behind.ts').BehindEvent) => Promise<void>)[];
  /** Called by the daemon index when Usage stopped a login's ferrets at its hard spend limit (`usage.budget-reached`); a feature adds its own. */
  readonly capListeners?: ((event: import('./lib/spend-cap-leads.ts').SpendCapEvent) => Promise<void>)[];
  readonly kernel: KernelPorts;
  readonly ferrets: FerretsApi;
  readonly conversation: ConversationApi;
  readonly asks: AsksApiV2;
  readonly usage: () => UsageHeadroomApi | undefined;
  /** Logins, when it is on: each login's sign-in word, quota and budget, for the auto-move's facts. Off: nothing is moved. */
  readonly logins?: () => LoginFactsApi | undefined;
  /** Accounts, when it is on: its one owner-hold yes or no. Off: nothing is moved (a hold cannot be checked). */
  readonly accounts?: () => OwnerHoldApi | undefined;
  /** Runtimes, when it is on: the catalog the auto-move chooses a login from. Off: nothing is moved. */
  readonly runtimes?: () => RuntimesApi | undefined;
  /** Board, when it is on: read at each sweep, never during build. */
  readonly board: () => BoardApi | undefined;
  /** Optional exact repository registry for the folder-trust prompt; Projects does not use Warden. */
  readonly projects?: () => Pick<ProjectsApi, 'list'> | undefined;
  /** Pulls, when it is on: the timing of every check on a pull request a ferret holds (CI waits), and GitHub asked afresh for a PR before the done check stops a reviewer or a waiting builder. Off: no CI wait is judged and no reviewer or waiting builder is stopped. */
  readonly pulls?: () => PullsApi | undefined;
  /** The Warden's own decision API, asked only for a command prompt the fixed rules have no opinion on; it may only refuse. Absent: rules only. */
  readonly decisions?: Pick<WardenDecisions, 'decide' | 'bindSpend'>;
  /** Terminals, when it is on: the liveness look at each ferret's own pane. Off, the liveness checks do not run. */
  readonly terminals?: () => TerminalsApi | undefined;
  /** MCP, when it is on: tells whether a server a ferret misses is still there. Off: a row is kept until the ferret stops or launches again. */
  readonly mcp?: () => Pick<McpApi, 'connections'> | undefined;
  /** Browsers, when it is on: it closes the browsers left under a ferret's pane. Off, that check does not run. */
  readonly browsers?: () => BrowsersApi | undefined;
  /**
   * A clock that only goes forward and is never set, in milliseconds: how long a ferret was REALLY watched (the five quiet minutes after
   * an interrupt are counted on it, never on the wall clock a person or NTP can move). Absent: `performance.now()`. A test lends one.
   */
  readonly monotonicMs?: () => number;
  /** The host's load now (`hostLoad`): the sus thresholds stretch by it. Absent: the machine's own. A test lends a quiet one. */
  readonly hostLoad?: () => HostLoad;
  /**
   * The built-in dialog rules each harness plugin provides, read now (`warden.dialog-rules.<harness>`): a harness that
   * provides none, or whose plugin is off, has none. Absent: no built-in rules at all.
   */
  readonly dialogRules?: () => readonly DialogRuleProvision[];
  /**
   * The job keeper, read now: a resumed ferret is told which kept jobs to re-attach to. NOT WIRED YET (GAP): Warden has no read of
   * the `jobs.keeper` hook (it is Ferrets' to offer) nor a Terminals port method for kept jobs. Absent or
   * unanswering: the turn names none, and the resume goes on.
   */
  readonly jobKeeper?: () => JobKeeperSource | undefined;
}

/** What the routes serve (today's `WardenSubsystem`, in the contract's words where they differ). */
export interface WardenSubsystem {
  /**
   * A scope narrows the ROWS of every list before its cut (see `WardenReadScope`). What a ferret is TOLD of the answer
   * is `ferretWardenView`'s, applied by the route: a scoped answer is never served as it is.
   */
  status(scope?: WardenReadScope): Promise<WardenStatusView>;
  verdicts(scope?: WardenReadScope): Promise<readonly WardenVerdict[]>;
  /** One report's text: the owner's and a person's. The route never asks for it on a ferret's behalf. */
  report(reportPath: string): Promise<string | undefined>;
  run(spawn: boolean): Promise<WardenRunView>;
  config(): ReturnType<WardenSweepService['view']>;
  /** `nameJevKey`: the same write also names the Jev key, so a save that must name it is ONE write of `warden.yaml`. */
  updateConfig(patch: unknown, options?: WardenSaveOptions): ReturnType<WardenSweepService['updateConfig']>;
  /** The owner's act of naming the Jev key in `warden.yaml`; held for the owner unless the kernel finds the caller is. */
  nameJevKey(): ReturnType<WardenSweepService['view']>;
  agenda(scope?: WardenReadScope): Promise<WardenAgendaView>;
  investigate(ferret: string, note?: string): Promise<WardenInvestigateView>;
  leave(ferret: string, duration: '1h' | '4h' | 'until_change'): ReturnType<WardenSweepService['leaveAlone']>;
  /** An event that may bring the next sweep forward (a turn ended, a ferret stopped). */
  nudgeSweep(trigger: 'turnEnd' | 'question' | 'paneDied'): void;
  /** A ferret was launched (started, resumed, revived, restarted, model switch): its quiet clock starts again now. */
  launched(ferret: string): void;
  /** A stop of this ferret was attempted (`ferret.stop_intent`): a real stop of a known launch is watched, and looked at again after its grace. */
  stopping(ferret: string, intent: string | undefined, launch: string | undefined): void;
  /** Whether Warden's own sweep is running as it should (the silence watch), for the status and the doctor. */
  selfWatch(): Promise<SelfWatchRead>;
  arm(): () => void | Promise<void>;
}

/** Teaching Ferretry a screen it does not know (`dialog-learn.ts`): what it clears, and the propose-then-save flow. */
export interface WardenDialogs {
  /** What Ferretry clears by itself, what the owner taught it and what waits for a yes. */
  rules(): Promise<DialogRulesView>;
  /** Propose a rule from a ferret's dialog, or save the one proposed (the owner's yes). */
  learn(request: DialogLearnRequest): Promise<DialogLearnAnswer>;
}
export type WardenApi = WardenSubsystem & {
  /** A compaction start/done report updates its monotonic grace window. */
  compacted(ferret: string, phase: 'start' | 'done'): void;
  readonly dialogs: WardenDialogs;
  /** Every stop needs somebody who takes it over: the open points, the ladder, `fy warden ack` (the port `openStops` is this). */
  readonly stops: StopLadderService;
  takeBootRecovery(input: AutoResumeDecideInput): Promise<HookDecision>;
};

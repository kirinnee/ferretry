import { WARDEN_BOOT_RECOVERY } from '../contract/boot-recovery.ts';
import { WARDEN_STUCK_WORK } from '../contract/stuck-work.ts';
import { WARDEN_APPROVED_WAITS } from '../contract/approved-waits.ts';
import { PROVIDER_HOSTS, WARDEN_OUTAGES } from '../contract/outages.ts';
import {
  WARDEN_STATE,
  WARDEN_REPORTS,
  WARDEN_JEV_CHECKS,
  WARDEN_REMEMBERED,
  WARDEN_DIALOG_FRAMES,
  WARDEN_EPISODE_KEY,
  WARDEN_ONE_PRESS,
  WARDEN_STOPS,
  WARDEN_STOP_CHAINS,
  WARDEN_SETUP_ANSWER,
} from '../contract/index.ts';
import { BoardPort } from '@ferretry/plugin-board/contract';
import { TidyPort } from '@ferretry/plugin-tidy/contract';
import { PullsPort } from '@ferretry/plugin-pulls/contract';
import { ProjectsPort } from '@ferretry/plugin-projects/contract';
import { BrowsersPort } from '@ferretry/plugin-browsers/contract';
import { ConversationPort } from '@ferretry/plugin-conversation/contract';
import { RuntimesPort } from '@ferretry/plugin-runtimes/contract';
import { TerminalsPort } from '@ferretry/plugin-terminals/contract';
import { VoicePort } from '@ferretry/plugin-voice/contract';
import { McpFerretsBehind, McpPort } from '@ferretry/plugin-mcp/contract';
import { BudgetReached } from '@ferretry/plugin-usage/contract';
import { AsksPortV2 } from '@ferretry/core-asks/contract/v2';
import { FerretsPort } from '@ferretry/core-ferrets/contract';
import { GatePort } from '@ferretry/core-gate/contract';
import { VaultPort } from '@ferretry/core-vault/contract';
import { AccountsPort, LoginChangesPort, LoginsPort, UsagePort } from '../contract/others.ts';

/** What the Warden hears: MCP's ferrets that miss a server, and Usage's hard spend cap (it tells the stopped ferrets' leads). */
export const subscribes = [McpFerretsBehind, BudgetReached];

export const needs = { ferrets: FerretsPort, conversation: ConversationPort, asks: AsksPortV2 };

/**
 * Optional (D2 #19): Usage and Logins give the auto-move its quota facts (with Runtimes' catalog), and Accounts gives
 * its one owner-hold yes or no (off or silent: a ferret is never moved, because a hold that cannot be checked is a
 * hold); Board as before; Terminals for the liveness look at each ferret's own pane (off:
 * `dead_monitor`, `sus_*` and `agent_frozen` do not run), Browsers to close the browsers left under it (off: that
 * check does not run).
 * Pulls gives the CI waits the timing of every check on a pull request a ferret holds (off: no CI wait is judged).
 * Runtimes and Voice are read by the settings tab only (britnee, optional uses): the runtime list for the
 * investigation login and model field (off: the model field is a plain text box) and whether the Jev key is set
 * (off: the key line is hidden). Gate (core, always on) is declared because the app half parses its `GET /v1/grants`
 * answer with Gate's own schema to know whether `warden.use` is open. None of Terminals, Browsers, Runtimes and Voice uses the Warden, so no cycle.
 */
export const uses = {
  usage: UsagePort,
  logins: LoginsPort,
  // Marks a login "allowed for automatic moves" in the same save as the settings (off: such a save is refused, nothing written).
  loginChanges: LoginChangesPort,
  accounts: AccountsPort,
  board: BoardPort,
  projects: ProjectsPort,
  // The done check asks GitHub afresh (through Pulls' one client) before it stops a reviewer (off: a reviewer is never stopped).
  pulls: PullsPort,
  terminals: TerminalsPort,
  browsers: BrowsersPort,
  runtimes: RuntimesPort,
  voice: VoicePort,
  mcp: McpPort,
  gate: GatePort,
  // The setup page files the Jev key in the secret store (GET and POST /v1/secrets): Vault is core and always on.
  vault: VaultPort,
  tidy: TidyPort,
};

export const state = [
  WARDEN_STATE,
  WARDEN_BOOT_RECOVERY,
  WARDEN_STUCK_WORK,
  WARDEN_APPROVED_WAITS,
  WARDEN_OUTAGES,
  WARDEN_REPORTS,
  WARDEN_JEV_CHECKS,
  WARDEN_REMEMBERED,
  WARDEN_DIALOG_FRAMES,
  WARDEN_EPISODE_KEY,
  WARDEN_ONE_PRESS,
  WARDEN_STOPS,
  WARDEN_STOP_CHAINS,
  WARDEN_SETUP_ANSWER,
];

export const network = ['api.typesafe.ai', ...PROVIDER_HOSTS] as const;

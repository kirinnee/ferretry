import type {
  CopyMeta,
  PasteRuleCreate,
  PasteRuleList,
  PasteRuleSettings,
  PasteRuleSettingsView,
  PasteRuleStaged,
  PasteRuleStageView,
} from '../../../contract/routes/index.ts';
import type { DaemonCaller } from '../../shell.ts';

/** Presentation port for `fy copy`. */
interface ICopyOutput {
  success(message: string): void;
  diagnostic(message: string): void;
}

/** The daemon calls `fy copy` needs: descriptions of copies and rules. None of them carries a value. */
export interface ICopyGateway {
  copies(sessionId: string): Promise<readonly CopyMeta[]>;
  rules(): Promise<PasteRuleList>;
  /** The secure-copy settings and the rules a profile program could satisfy. */
  ruleSettings(): Promise<PasteRuleSettingsView>;
  /**
   * `PUT /v1/copy-rules/settings`: the settings as the daemon now keeps them. Used to turn `allowProfileTargets` OFF;
   * turning it on is staged ({@link stageProfileTargets}) and confirmed with a passkey.
   */
  changeRuleSettings(settings: PasteRuleSettings): Promise<PasteRuleSettings>;
  /**
   * STAGES a paste rule (owner decision !A244). There is NO commit here, on purpose: a paste rule is made only with a
   * passkey bound to its stage, which the machine's token cannot prove, so the owner commits it in the app.
   */
  stageRule(rule: PasteRuleCreate): Promise<PasteRuleStaged>;
  /** STAGES turning on programs in your own profile, with the rules it widens; the owner approves it in the app. */
  stageProfileTargets(): Promise<PasteRuleStaged>;
  /** Where a staged paste rule stands, for the wait. */
  ruleStage(stage: string): Promise<PasteRuleStageView>;
  removeRule(id: string): Promise<void>;
}

export type CopyApiClient = DaemonCaller;

/** Who is running the command: the same two facts decide that it is a ferret and refuse it. */
interface CallerPorts {
  /** `FY_SESSION_ID`: set when this CLI runs inside a ferret's pane. */
  readonly ownSessionId: string | undefined;
  /** The agent's credential in this pane's environment (see `paneCredentialMarker`). */
  readonly agentCredential: string | undefined;
}

export interface CopyPorts extends CallerPorts {
  readonly gateway: ICopyGateway;
  readonly out: ICopyOutput;
  readonly sleep: (ms: number) => Promise<void>;
  readonly nowMs: () => number;
}

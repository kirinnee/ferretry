import type { HarnessKey, ResumeOptions, FerretRecord, ScriptName } from '../../../contract/index.ts';
import type { CauseActor } from '../../../contract/causes.ts';
import type { ResumeActor } from '../session/resume/types.ts';

/**
 * Where a move relaunches a ferret: everything the move restamps — the runtime it moved onto, the harness that runtime
 * is, the conversation it resumes and the model it runs. The previous login never carries over (a runtime is one
 * credential, and the moves module records none): the target runtime is resolved by the SAME `resolveRuntime` a start
 * uses, which gives it its own login (or refuses before the live pane is released).
 */
export interface ResumeTarget {
  readonly runtime: string;
  readonly harness: HarnessKey;
  /**
   * The harness conversation the relaunch resumes. Absent means a fresh start: the previous conversation belongs to the
   * runtime moved off and is never resumed by the target.
   */
  readonly conversation?: string;
  /** The model the relaunch runs; absent leaves the start options' model as it is. */
  readonly model?: string;
  /**
   * The effort the relaunch runs on, as the move recorded it. Absent means none: the target starts on its own login's
   * setting (effort vocabularies differ between harnesses), never the previous runtime's effort.
   */
  readonly effort?: string;
}

/**
 * The port's resume options plus what only this service's callers set (never on the port): the owner's confirmation a
 * route supplies for a cut-off ferret, and what a MOVE sets — replacing a live pane, and the {@link ResumeTarget} the
 * relaunch is on.
 */
export interface ServiceResumeOptions extends Omit<ResumeOptions, 'actor' | 'queued'> {
  readonly confirmRestore?: () => void;
  /**
   * Who the revive's cause names, decided by the consumer's PORT from who the consumer is (never from the origin a plugin
   * states). Absent: the service decides from the admitted origin, for its own routes.
   */
  readonly causeActor?: CauseActor;
  /**
   * Replace a LIVE pane instead of keeping the ferret running as it is: the pane is stopped and the ferret relaunched
   * through the ordinary launch (new token, harness home, environment). A move sets it, and so does the Warden's own
   * resume (`ResumeOptions.replaceLiveTerminal`, checked at the port).
   */
  readonly replaceLiveTerminal?: boolean;
  /**
   * The runtime, login and harness the relaunch is on, written onto the ferret's record before it launches (the record is
   * their one owner), so the start gate and the launch both see the target and never the previous runtime.
   */
  readonly target?: ResumeTarget;
  /** Send the ferret's first message, which was never sent (the page's "Send it now"), once. Refused, and nothing started, when none waits. */
  readonly sendFirst?: true;
  /**
   * Start only: a first message that a failed start never typed is left unsent. A person's Resume in the app sets it, for the page shows the
   * words with a button of their own; a person's new words leave it as well. Absent (a restart, an approval, a terminal, a ferret), such a
   * message is typed as the start would have.
   */
  readonly leaveFirst?: true;
  /**
   * Who asked, for the author recorded beside the revive's turn document (today's `resumeTurnAuthor`): ATTRIBUTION only,
   * never authority. Absent: `unknown`, so the turn names no author.
   */
  readonly actor?: ResumeActor;
  /** Whose script sent the words, where no person typed them (`scriptBehind`): the turn is the script's, and opens with the line that says so. */
  readonly script?: ScriptName;
  /**
   * The state the ferret must STILL be in, judged under its own queue before anything is decided (today's auto-resume
   * `expectedStatus: 'failed'`): false refuses the resume with nothing written or launched. The auto-resume sets it, so
   * a person who stopped, resumed or archived the ferret in the meantime wins (W2-a).
   */
  readonly expect?: (record: FerretRecord) => boolean;
  /**
   * Called once everything that can refuse WITHOUT launching has passed (the target, the start gate, the launch's own
   * preconditions) and BEFORE the live pane is released or anything is written to the record: a move writes its own
   * documents here, so a refusal leaves them as they were, byte for byte. A throw refuses the resume with the pane unchanged.
   */
  readonly committed?: () => Promise<void>;
  /** Called once the live pane is gone, before the relaunch: words that join its message. One that throws adds nothing. */
  readonly afterPane?: () => Promise<string | undefined>;
}

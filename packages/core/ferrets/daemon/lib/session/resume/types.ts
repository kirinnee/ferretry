import type { QueueAuthor } from '../../protocol/session.ts';
import { type SessionLaunchInstructions, type SessionStatus, SessionStatusSchema } from '../../protocol/session.ts';
import { z } from 'zod';
import type { SessionId } from '../../session-id.ts';

/**
 * Which statuses a resume can act on: EVERY status the protocol's state document may hold.
 *
 * It used to be the LIFECYCLE's own six plus `retrying`, and that was a defect the moment the route
 * was mounted. The status this parses comes off `state.json`, which `SessionStateSchema` governs, and
 * that schema has sixteen — so a session sitting in `stalled`, `rate_limited`, `awaiting_question`,
 * `thinking`, `tool_running`, `interrupted`, `waiting` or `completed` failed to parse here, the
 * repository answered "no target", and `POST /v1/sessions/:id/resume` told the operator
 * `session not found` about a session `GET /v1/sessions` was listing at that same moment.
 *
 * Those are not obscure states: `stalled` and `rate_limited` are the two an operator revives FROM,
 * and they are also the two a move onto another account exists for. Reading the document with
 * its own schema is what makes the answer honest — a status the resume policy has no special opinion
 * about is simply a non-terminal one, which is what it was.
 */
export const ResumableSessionStatusSchema = SessionStatusSchema;
export type ResumableSessionStatus = SessionStatus;

/**
 * Statuses from which a session will never run again without a deliberate revive.
 *
 * `completed` joins the two the lifecycle knew about, and for exactly their reason: a session that
 * finished its work has no agent left to type into, so its leftover pane is not a session to send a
 * message to — a revive replaces it. Every other status is a session that may still be running,
 * including `stalled` and `rate_limited`, where the pane is usually alive and the send shortcut is
 * the right answer.
 */
export const TERMINAL_RESUME_STATUSES: ReadonlySet<ResumableSessionStatus> = new Set([
  'failed',
  'stopped',
  'completed',
]);

/**
 * Who asked. An operator at a CLI and an automatic reviver reach the same method, and they must not
 * get the same policy: only the automated path may be suppressed by a duplicate-work heuristic.
 * `device` is the owner in the app on a paired device (`device:<id>`): a person, like `admin-ui`.
 */
const ResumeActorSchema = z.enum(['admin-cli', 'admin-ui', 'device', 'peer', 'warden', 'daemon', 'unknown']);
export type ResumeActor = z.infer<typeof ResumeActorSchema>;

/** What the terminal itself shows, independent of what any record claims. */
export interface PaneObservation {
  /** A pane exists under this session's name. */
  readonly alive: boolean;
  /** The pane exists but its process is gone — a shell that outlived its agent. */
  readonly dead: boolean;
  /** The harness is at a prompt and will accept typed input. */
  readonly promptReady: boolean;
}

/** One session, as everything in this slice reads it. */
export interface ResumeTarget {
  readonly id: SessionId;
  readonly status: ResumableSessionStatus;
  readonly mode: 'auto' | 'interactive';
  readonly cwd: string;
  /** Batch slug, if the client set one. Never lineage. */
  readonly label?: string | undefined;
  readonly turn: number;
  readonly retryAttempt?: number | undefined;
  /** A structured question the agent asked and nobody answered. */
  readonly pendingQuestion?: { readonly toolUseId: string } | undefined;
  /** Set when the session is quarantined awaiting a person; the value names why. */
  readonly needsHumanKind?: string | undefined;
  /** How many transient relaunch failures may be retried automatically. */
  readonly transientRetryBudget?: number | undefined;
}

/** A resume the daemon declined to perform. Distinct from a resume that was attempted and failed. */
export class ResumeRefused extends Error {
  constructor(
    message: string,
    /** PROVED: the new program ended at its start (its pane is gone, or holds only a dead program). A slow or busy one never says this. */
    readonly endedAtStart = false,
  ) {
    super(message);
    this.name = 'ResumeRefused';
  }
}

/** Durable boundary for resume: reads the target and records each transition it makes. */
export interface ResumeRepository {
  read(id: SessionId): Promise<ResumeTarget | undefined>;
  /** Every live session, for the duplicate-work heuristic. Terminal ones may be included. */
  list(): Promise<readonly ResumeTarget[]>;
  transition(id: SessionId, change: ResumeTransition): Promise<ResumeTarget>;
}

/** One durable state change a resume makes, named by the event it journals. */
export interface ResumeTransition {
  readonly event:
    | 'session.resuming'
    | 'session.resumed'
    | 'session.resume_false_terminal_averted'
    | 'session.retry_scheduled'
    | 'session.failed'
    | 'session.question_cancelled'
    | 'session.composer_discarded';
  readonly status?: ResumableSessionStatus | undefined;
  readonly turn?: number | undefined;
  readonly retryAttempt?: number | undefined;
  readonly reason?: string | undefined;
  /** When a terminal verdict was reached; a transition that ends nothing leaves the old stamp. */
  readonly finishedAt?: string | undefined;
  readonly clearPendingQuestion?: boolean | undefined;
  readonly clearNeedsHuman?: boolean | undefined;
  readonly data?: Readonly<Record<string, string | number | boolean>> | undefined;
  /** The launch fact a relaunch just produced, written over the previous pane's. */
  readonly launchInstructions?: SessionLaunchInstructions | undefined;
}

/** The terminal a resume replaces. Every call goes through the injected tmux port, never a shell. */
export interface ResumeLauncher {
  observe(id: SessionId): Promise<PaneObservation>;
  /** Captures the final frame before a pane is destroyed, so discarded composer text is recoverable. */
  snapshot(id: SessionId): Promise<void>;
  /** Kills the pane this daemon created for this session, and nothing else. */
  kill(id: SessionId, reason: string): Promise<void>;
  /** Replaces the pane; answers what the replacement was told, as the lifecycle launcher's `launch` does. */
  relaunch(id: SessionId): Promise<SessionLaunchInstructions | undefined>;
  deliver(id: SessionId, instruction: string): Promise<void>;
  /**
   * Independently re-probes after a relaunch error. A readiness failure is one observation; the
   * pane and process tree are another, and only their agreement justifies a terminal verdict.
   */
  confirmExit(id: SessionId): Promise<{ readonly confirmed: boolean; readonly pane: PaneObservation }>;
}

/** Where a revived agent reads its new turn. */
export interface ResumeTurnStore {
  /**
   * Persists the turn document and returns the absolute file the agent must open. `by`, when given, is
   * kept beside it as metadata — who the turn is from — and never written into the document.
   */
  writeTurn(id: SessionId, turn: number, document: string, by?: QueueAuthor): Promise<string>;
  /** Clears the completion markers a previous turn left, so a stale one cannot end the new one. */
  clearMarkers(id: SessionId): Promise<void>;
}

/** Whether a first launch for this session is still in flight, and how a caller waits for it. */
export interface LaunchGate {
  launching(id: SessionId): boolean;
  /** Resolves true once the launch settled, false if it did not within the budget. */
  awaitSettled(id: SessionId, timeoutMs: number): Promise<boolean>;
  /** Registers this resume's own relaunch, so the reflex layer grants it the same amnesty. */
  register(id: SessionId): { release(): void };
}

/** What a completed resume did, so a caller can report it without re-reading the record. */
export interface ResumeOutcome {
  readonly target: ResumeTarget;
  readonly disposition: 'sent' | 'revived' | 'retry-scheduled' | 'preserved';
  /** Set when a retry was scheduled, so the caller knows when to fire it. */
  readonly retryDelayMs?: number | undefined;
  /**
   * Exactly what was typed into the pane for the request's message: the message itself when it was
   * sent to a live agent, or the pointer to the turn it was written to when a relaunch carried it.
   * The transcript records THIS text as what the user said, so a caller proving the message arrived
   * must look for it rather than for the message. Absent when nothing was typed, or when a failed
   * relaunch leaves it unknown.
   */
  readonly delivered?: string | undefined;
}

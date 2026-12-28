import type { HarnessDialog } from '../../protocol/session-dialog.ts';
import type { PermissionRequest } from '../../protocol/session-permission.ts';
import type { SessionState, SessionTurnState } from '../../protocol/session.ts';
import type { TranscriptEvent } from '../peers/transcript.ts';
import {
  isTurnStatus,
  observeTurn,
  settleHarnessDialog,
  settlePermissionRequest,
  settleTurnPrompt,
  settleTurnState,
  type TurnObservation,
  type TurnPaneEvidence,
  transcriptTurnPhase,
  transcriptLoginEnded,
  limitIsOfNow,
  limitKeyOf,
  transcriptUsageLimit,
  type UsageLimit,
} from '../peers/turn.ts';

/** How much of a transcript's end a turn decision reads: the last turn boundary is always near the end. */
export const TURN_TAIL_EVENTS = 80;

/** The durable fields a turn decision reads — what the main thread tells an observer about a session. */
export type TurnFacts = Pick<
  SessionState,
  | 'status'
  | 'turn'
  | 'pendingQuestion'
  | 'turnState'
  | 'turnPrompt'
  | 'permissionRequest'
  | 'harnessDialog'
  // when the ferret was last launched: a limit written before it belongs to an earlier login (see `limitIsOfNow`)
  | 'startedAt'
  | 'launchedAt'
>;

/** The instant the ferret was last launched, epoch milliseconds, or nothing when its document does not say. */
function launchedAtMsOf(facts: TurnFacts): number | undefined {
  const times = [facts.launchedAt, facts.startedAt]
    .map(each => (each === undefined ? NaN : Date.parse(each)))
    .filter(each => Number.isFinite(each));
  return times.length === 0 ? undefined : Math.max(...times);
}

/** A recorded change, as the journal and the event stream carry it. */
export interface TurnStateChange {
  readonly from: SessionTurnState | undefined;
  readonly to: SessionTurnState | undefined;
  /** The harness dialog behind `to`, recorded as `turnPrompt`; absent clears it. */
  readonly prompt?: string | undefined;
  /** The tool-permission prompt behind `to`, recorded as `permissionRequest`; absent clears it. */
  readonly request?: PermissionRequest | undefined;
  /** The harness's own dialog behind `to`, recorded as `harnessDialog`; absent clears it. */
  readonly dialog?: HarnessDialog | undefined;
  /**
   * The usage limit the transcript says the newest turn ended on (Codex writes it on the turn boundary and
   * shows no dialog), so the change records the session `rate_limited`; absent proves no limit.
   */
  readonly limit?: UsageLimit | undefined;
  /**
   * The pane has just begun to show a `login-ended` dialog (this look, not the one before): a HINT for Logins to read the
   * login's file. It changes no turn state and records no dialog.
   */
  readonly loginEndedHint?: true | undefined;
}

/** What one look at a LIVE session found: its transcript tail and one frame of its pane. */
export interface TurnLook {
  /** The transcript tail, or `undefined` when no transcript is proved to be this session's yet. */
  readonly transcript: readonly TranscriptEvent[] | undefined;
  /** One live frame of the agent's pane, or `undefined` when there is no pane to read. */
  readonly pane: TurnPaneEvidence | undefined;
  /** Whether the ferret's owner stores an open question (`turn.question-open`); absent when nothing answers. */
  readonly questionOpen?: boolean | undefined;
  /** The daemon's clock for this look, epoch milliseconds: a limit whose own reset has passed is not a limit of now. Absent: not judged. */
  readonly nowMs?: number | undefined;
}

/** The turn part's answer: the observation to remember for the next look, and the change to record. */
export interface TurnStep {
  readonly observation: TurnObservation | undefined;
  readonly change: TurnStateChange | undefined;
}

/**
 * One turn decision for one session, from its facts, the observation before this one and what this look
 * found — the body of what the turn watcher did per session per tick, with every changing value passed in.
 *
 * `look` is read only for a live session (see {@link isTurnStatus}); a session that is not live has its
 * record cleared and needs nothing looked at. A live session with no look decides nothing this time.
 *
 * A request or a dialog is compared by its id, a digest of everything a person decides on: somebody at
 * the terminal moving the cursor between rows is not a new one and records nothing.
 */
export function stepTurn(
  facts: TurnFacts,
  previous: TurnObservation | undefined,
  look: TurnLook | undefined,
): TurnStep {
  const live = isTurnStatus(facts.status);
  const observed =
    live && look !== undefined
      ? observeTurn({
          state: facts,
          transcript: look.transcript === undefined ? 'unknown' : transcriptTurnPhase(look.transcript),
          pane: look.pane,
          questionOpen: look.questionOpen,
        })
      : undefined;
  // A transcript tail that says the turn failed because the sign-in ended is the same HINT as the pane dialog (Codex writes no
  // dialog): carried on the observation, so it is edge-triggered once per failed turn. It never touches the turn state.
  const hinted =
    observed !== undefined && look?.transcript !== undefined && transcriptLoginEnded(look.transcript)
      ? { ...observed, loginEndedHint: true as const }
      : observed;
  // The limit the transcript's end shows, when it is one of NOW (not the leftover of an earlier login, not one whose reset has
  // passed). It rides on the OBSERVATION like the sign-in hint, so it is edge-triggered: a turn that begins and ends between two
  // looks (your-turn to your-turn, the login already full) changes no turn state and still records the limit, once.
  const found = live && look?.transcript !== undefined ? transcriptUsageLimit(look.transcript) : undefined;
  const limit = found !== undefined && limitIsOfNow(found, launchedAtMsOf(facts), look?.nowMs) ? found : undefined;
  const observation = hinted !== undefined && limit !== undefined ? { ...hinted, limitKey: limitKeyOf(limit) } : hinted;
  const next = settleTurnState(facts.turnState, observation, previous, live);
  // A turn recorded as WORKING proves no limit (the provider took it), so the edge changes nothing there: the change that ends
  // the turn carries the limit itself, once the look after has confirmed the turn ended.
  const freshLimit =
    observation?.limitKey !== undefined && observation.limitKey !== previous?.limitKey && next !== 'working';
  const prompt = settleTurnPrompt(facts.turnPrompt, next, observation);
  const request = settlePermissionRequest(facts.permissionRequest, next, observation);
  const dialog = settleHarnessDialog(facts.harnessDialog, next, observation);
  // Edge-triggered: once per appearance, so a dialog that stays on screen hints once.
  const hint = observation?.loginEndedHint === true && previous?.loginEndedHint !== true;
  if (
    !hint &&
    !freshLimit &&
    next === facts.turnState &&
    prompt === facts.turnPrompt &&
    request?.id === facts.permissionRequest?.id &&
    dialog?.id === facts.harnessDialog?.id
  )
    return { observation, change: undefined };
  return {
    observation,
    change: {
      from: facts.turnState,
      to: next,
      ...(prompt === undefined ? {} : { prompt }),
      ...(request === undefined ? {} : { request }),
      ...(dialog === undefined ? {} : { dialog }),
      ...(limit === undefined ? {} : { limit }),
      ...(hint ? { loginEndedHint: true as const } : {}),
    },
  };
}

/**
 * Whether a session that is not live leaves the turn part anything to decide. For such a session every
 * settle answers nothing, so a change is recorded exactly when one of these four is still recorded — and
 * once none is, it never will be again until the session is live.
 */
export function turnLeftToSettle(facts: TurnFacts): boolean {
  return (
    isTurnStatus(facts.status) ||
    facts.turnState !== undefined ||
    facts.turnPrompt !== undefined ||
    facts.permissionRequest !== undefined ||
    facts.harnessDialog !== undefined
  );
}

/** The turn facts of a session document — the few fields the main thread tells an observer. */
export function turnFactsOf(state: SessionState): TurnFacts {
  return {
    status: state.status,
    turn: state.turn,
    ...(state.pendingQuestion === undefined ? {} : { pendingQuestion: state.pendingQuestion }),
    ...(state.turnState === undefined ? {} : { turnState: state.turnState }),
    ...(state.turnPrompt === undefined ? {} : { turnPrompt: state.turnPrompt }),
    ...(state.permissionRequest === undefined ? {} : { permissionRequest: state.permissionRequest }),
    ...(state.harnessDialog === undefined ? {} : { harnessDialog: state.harnessDialog }),
    ...(state.startedAt === undefined ? {} : { startedAt: state.startedAt }),
    ...(state.launchedAt === undefined ? {} : { launchedAt: state.launchedAt }),
  };
}

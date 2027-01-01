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
  limitPatch,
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
  // the limit recorded for it, if one is: a turn that passed without one lets it go
  | 'quota'
  // when the ferret was last launched: a limit written before it belongs to an earlier login (see `limitIsOfNow`)
  | 'startedAt'
  | 'launchedAt'
>;

/** The instant the ferret was last launched, epoch milliseconds, or nothing when its document does not say. */
function launchedAtMsOf(facts: Pick<TurnFacts, 'launchedAt' | 'startedAt'>): number | undefined {
  const times = [facts.launchedAt, facts.startedAt]
    .map(each => (each === undefined ? NaN : Date.parse(each)))
    .filter(each => Number.isFinite(each));
  return times.length === 0 ? undefined : Math.max(...times);
}

/** When the newest turn the transcript shows began, and the newest one the agent FINISHED: when it began and, where that is written, was over (epoch ms). */
interface TurnBeginnings {
  readonly newest?: number;
  readonly finished?: { readonly began: number; readonly over: number | undefined };
}

/** When the transcript wrote this event, epoch ms, or nothing when it does not say. */
const writtenAt = (event: TranscriptEvent): number | undefined => {
  const at = event.timestamp === undefined ? Number.NaN : Date.parse(event.timestamp);
  return Number.isFinite(at) ? at : undefined;
};

/**
 * A turn is named by when it BEGAN: a message to the agent (a person's, or the harness's own, as for a background task that is done), or the
 * boundary Codex writes. Its end is no name: Claude can close one reply with more than one record. Finished is a turn with a completed boundary
 * after something the agent said or did, so an interrupted one, a compaction and a cleared chat are none.
 */
function turnBeginnings(events: readonly TranscriptEvent[]): TurnBeginnings {
  let newest: number | undefined;
  let closed = false;
  let worked = false;
  let over: number | undefined;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index] as TranscriptEvent;
    if (event.kind === 'turn' && event.state !== 'started') {
      // A boundary further back with work between it and the newer one is the same turn's: Claude closed its reply twice.
      over = closed ? over : writtenAt(event);
      closed = event.state === 'completed';
      if (!closed) worked = false;
      continue;
    }
    const opens =
      event.kind === 'turn' || (event.kind === 'message' && event.role === 'user' && event.compactSummary !== true);
    if (!opens) {
      if (event.role === 'assistant') worked = true;
      continue;
    }
    const began = writtenAt(event);
    if (began !== undefined) {
      newest ??= began;
      if (closed && worked) return { newest, finished: { began, over } };
    }
    closed = false;
    worked = false;
  }
  return newest === undefined ? {} : { newest };
}

/** The latest of these instants, or nothing when none is known. */
const latest = (...instants: readonly (number | undefined)[]): number | undefined => {
  const known = instants.filter(each => each !== undefined);
  return known.length === 0 ? undefined : Math.max(...known);
};

/** The limit the transcript's end shows, when it is one of NOW: not the leftover of an earlier login, not one whose reset has passed. */
function limitOfNow(
  facts: Pick<TurnFacts, 'launchedAt' | 'startedAt'>,
  transcript: readonly TranscriptEvent[],
  nowMs: number | undefined,
): UsageLimit | undefined {
  const found = transcriptUsageLimit(transcript);
  return found !== undefined && limitIsOfNow(found, launchedAtMsOf(facts), nowMs) ? found : undefined;
}

/** Whether the ferret stands at its harness's own question about a usage limit, and at nothing else that waits for a person. */
export function asksAboutLimit(
  state: Pick<TurnFacts, 'turnState' | 'harnessDialog' | 'permissionRequest' | 'pendingQuestion'>,
): boolean {
  return (
    state.turnState === 'needs-input' &&
    state.harnessDialog?.kind === 'usage-limit' &&
    state.permissionRequest === undefined &&
    (state.pendingQuestion ?? null) === null
  );
}

/**
 * Whether the harness's question about a usage limit stands where the turn is OVER: the limit is what cut it. Both are asked for. The question
 * alone is words on a screen, and a limit alone may have another question over it, one that stands in the middle of a call.
 */
export function limitCutTurn(state: TurnFacts, transcript: readonly TranscriptEvent[], nowMs: number): boolean {
  return asksAboutLimit(state) && limitOfNow(state, transcript, nowMs) !== undefined;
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
  /**
   * A turn began and ended since the look before this one and no look saw it at work: it changed no recorded turn, so it is told by this alone.
   * The instant it was over, epoch ms (this look's, where the transcript does not say).
   */
  readonly passed?: number | undefined;
}

/**
 * Up to which turn everything is accounted for after this look, and whether one {@link TurnStep.passed} unseen.
 *
 * The first look only remembers, and a turn from before the newest launch is never news: what ended before this watch, a move or a restart is
 * nobody's to hear of now. A ferret seen (or recorded) at work accounts for its newest turn, which is told by the change that ends it.
 */
function accountForTurns(
  facts: TurnFacts,
  previous: TurnObservation | undefined,
  observation: TurnObservation,
  look: TurnLook,
): Pick<TurnObservation, 'turnsUpTo'> & Pick<TurnStep, 'passed'> {
  const { newest, finished } = look.transcript === undefined ? {} : turnBeginnings(look.transcript);
  const before = previous?.turnsUpTo;
  if (before === undefined) return { turnsUpTo: look.nowMs ?? newest };
  const known = latest(before, launchedAtMsOf(facts)) as number;
  // With no transcript to name that turn (a new ferret's is not proved to be its own yet), all up to this look is accounted for: read later, the
  // turn the change has told would be news a second time. With one, its newest beginning is the bound, so a message that waits is not lost.
  if (observation.state === 'working' || facts.turnState === 'working')
    return { turnsUpTo: latest(known, look.transcript === undefined ? look.nowMs : newest) };
  // At its prompt by the rule that RECORDS a turn's end: a confirmed look, or two in a row. Otherwise the next look says.
  const atRest = observation.state === 'your-turn' && (observation.confirmed || previous?.state === observation.state);
  if (!atRest || finished === undefined || finished.began <= known) return { turnsUpTo: known };
  return { turnsUpTo: finished.began, passed: finished.over ?? look.nowMs ?? finished.began };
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
  const limit = live && look?.transcript !== undefined ? limitOfNow(facts, look.transcript, look.nowMs) : undefined;
  const limited = hinted !== undefined && limit !== undefined ? { ...hinted, limitKey: limitKeyOf(limit) } : hinted;
  const turns =
    limited === undefined || look === undefined ? undefined : accountForTurns(facts, previous, limited, look);
  const observation =
    limited === undefined || turns?.turnsUpTo === undefined ? limited : { ...limited, turnsUpTo: turns.turnsUpTo };
  const passed = turns?.passed === undefined ? {} : { passed: turns.passed };
  const next = settleTurnState(facts.turnState, observation, previous, live);
  // A turn recorded as WORKING proves no limit (the provider took it), so the edge changes nothing there: the change that ends
  // the turn carries the limit itself, once the look after has confirmed the turn ended.
  const freshLimit =
    observation?.limitKey !== undefined && observation.limitKey !== previous?.limitKey && next !== 'working';
  // And a turn that passed UNSEEN without a limit ends the one on record: the provider took it, and no look will ever say so again.
  // Never because a limit is only GONE: one whose reset passed with no turn keeps its ferret at the limit, and the Warden sets that one
  // going again. So the transcript's own end is asked, not the limit of now, and the writer's rule whether there is one to let go.
  const limitOver =
    passed.passed !== undefined &&
    look?.transcript !== undefined &&
    transcriptUsageLimit(look.transcript) === undefined &&
    limitPatch(facts, observation?.dialog, passed.passed, { limit: undefined, to: next }) !== undefined;
  const prompt = settleTurnPrompt(facts.turnPrompt, next, observation);
  const request = settlePermissionRequest(facts.permissionRequest, next, observation);
  const dialog = settleHarnessDialog(facts.harnessDialog, next, observation);
  // Edge-triggered: once per appearance, so a dialog that stays on screen hints once.
  const hint = observation?.loginEndedHint === true && previous?.loginEndedHint !== true;
  if (
    !hint &&
    !freshLimit &&
    !limitOver &&
    next === facts.turnState &&
    prompt === facts.turnPrompt &&
    request?.id === facts.permissionRequest?.id &&
    dialog?.id === facts.harnessDialog?.id
  )
    return { observation, change: undefined, ...passed };
  return {
    observation,
    ...passed,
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
    ...(state.quota === undefined ? {} : { quota: state.quota }),
    ...(state.startedAt === undefined ? {} : { startedAt: state.startedAt }),
    ...(state.launchedAt === undefined ? {} : { launchedAt: state.launchedAt }),
  };
}

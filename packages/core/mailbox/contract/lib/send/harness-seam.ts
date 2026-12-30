import type {
  DeliveryOutcome,
  FerretHarness,
  FerretId,
  FerretsApi,
  HarnessDeliveryFailure,
  HarnessRefusal,
  HarnessStopRefusal,
  PaneNotReadyReason,
  QueueOutcome,
  RunnerPaneObservation,
} from '@ferretry/core-ferrets/contract';
import { ApiError, REFUSAL_SENTENCES } from '@ferretry/kernel/contract';
import type { TurnStopped } from './interrupt.ts';
import { composerOccupiedRefusal, composerUnreadableRefusal, SendRefused, type SendTarget } from './types.ts';
import { authorizeSend } from './policy.ts';
import { SessionSendError } from './errors.ts';
import { tryParseSessionId } from '../../session-id.ts';
import type { SendSenderKind } from '../../stores.ts';
import { heldForTyping } from '../queue/delivery.ts';

/**
 * THE TERMINAL SEAM: what Conversation types into a ferret, and the stop it presses, go through Ferrets' harness seam
 * (`FerretsApi.harness`). Ferrets' runner already acts on the ferret's terminal for every write it makes (Vault's holds
 * apply there), so this file wraps NOTHING in an act of its own: an outer act on that terminal would wait on the inner
 * one and neither would settle.
 *
 * The seam is the one place an answer of the harness becomes Conversation's words, so every route and the port answer a
 * pane that is gone, a hold, a pane that never came to a prompt or a plugin that is off the same way.
 */
export interface TerminalSeam {
  /**
   * Opens the ferret's terminal. Throws before anything can be typed when the ferret is unknown (404) or Ferrets offers
   * no seam (503), so a send records nothing then. It names no caller: sending and interrupting have no target rule
   * (the path names where the message goes, for every caller), so Ferrets' mayTouch is not asked.
   */
  bind(ferret: string, sender?: SendSenderKind): Promise<BoundTerminal>;
}

/**
 * Which of the seam's two actions are live. Ferrets' `deliver` answers a closed taxonomy (nothing typed, or typed and
 * not proven) and its `interrupt` presses the harness's own stop key under the harness's rule, so the daemon wires
 * {@link HARNESS_OPEN}. A closed action answers 503 before anything is opened, typed or kept.
 */
export interface HarnessGate {
  readonly send: boolean;
  readonly interrupt: boolean;
}

/** Both actions live: what the daemon wires (`daemon/index.ts`). */
export const HARNESS_OPEN: HarnessGate = { send: true, interrupt: true };

/** Said by a send while its gate is closed: what is unavailable and why, in the person's words. */
export const SEND_UNAVAILABLE =
  "Sending a message to a ferret from here is not available yet: this machine cannot yet tell safely whether the ferret is busy, waiting at a dialog or holding a draft, so a message could be lost or typed twice. Type it in the ferret's terminal for now.";

/** Said by an interrupt while its gate is closed. */
export const INTERRUPT_UNAVAILABLE =
  "Stopping a ferret's turn from here is not available yet: this machine cannot yet tell safely whether the ferret is working or waiting at its prompt, so a stop could quit the agent instead. Stop it in the ferret's terminal for now.";

/**
 * Said by the send service's own typing ports (a numbered turn, a queued payload, a revive), which this host does not
 * run through that service: a send is typed by the host's own path, so these refuse rather than type a second way.
 */
export const SEND_PATH_UNWIRED =
  "This part of sending runs through the daemon's own send path, not here, so nothing was typed. Send the message again, or type it in the ferret's terminal.";

/**
 * ONE FIXED SENTENCE PER REASON a pane never came to a prompt. Nothing of the message was typed, so the same send may
 * go again. Today's answer quoted the runner's message (the terminal session's name, a dialog's prompt line); this
 * answer says only the closed reason and the remedy.
 */
export const NOT_READY_SENTENCES: Readonly<Record<PaneNotReadyReason, string>> = {
  busy: 'the agent never came to a prompt: it is still working on its turn, so nothing was typed; send it again once its turn ends',
  dialog:
    'the agent never came to a prompt: it is waiting at a dialog on its screen, so nothing was typed; answer the prompt on its screen, then send it again',
  exited:
    'the agent never came to a prompt: its terminal has gone, so nothing was typed; revive the ferret, then send it again',
};

/**
 * Said when the message WAS typed and nothing proved it landed. It is never typed again: it may be in the agent's box
 * now, or still on its way there. Retry, Clear and Enter on a send are not served from here yet, so the person is sent
 * to the ferret's terminal.
 */
export const UNCONFIRMED_SENTENCE =
  "the message was typed into the agent's box, but the agent has not shown it there yet, so it was not typed again. It may still appear: check the ferret's terminal before sending it again";

/** Said when the message was typed and stayed in the agent's box after Enter: the agent has not read it. */
export const STRANDED_SENTENCE =
  "the message was typed into the agent's box but stayed there after Enter, so the agent has not read it and it was not typed again. Press Enter on it in the ferret's terminal, or clear it there before sending it again";

/** Said by a stop the harness could not press because the ferret's terminal could not be reached. */
const INTERRUPT_NO_PANE =
  "the ferret's turn could not be stopped: its terminal is gone or could not be read, so nothing was pressed. Try Stop again, or revive the ferret if it has stopped";

/** Said by a stop that looked for about a second and found the screen moving under the key each time: the ferret writes on. */
const STOP_MOVED = 'Stop did not reach the ferret: its screen kept moving, so nothing was pressed. Press Stop again';
/** Said to a person's Stop that pressed nothing, since nothing showed a running turn. */
export const NO_TURN_TO_STOP =
  'nothing was pressed: the ferret shows no turn that runs. If it still works, press Stop again';
const SEND_NOW_RUNS =
  'the ferret did not stop for your message: it still goes on with its turn, so nothing was typed. Send it again';
const SEND_NOW_MOVED =
  'the ferret could not be stopped for your message: its screen kept moving, so nothing was pressed and nothing was typed. Send it again';

/** One ferret's terminal, as Ferrets opened it. */
interface BoundTerminal {
  /**
   * Types one message. Throws the answer the send routes give for a refusal (nothing was typed), {@link Unconfirmed}
   * when it was typed and not proven, or {@link MaybeTyped} when the runner failed in a way nobody could classify.
   */
  deliver(text: string): Promise<DeliveryOutcome>;
  /**
   * Puts one message into the BUSY pane's own queue (Ferrets' `queue`, the runner's `TmuxPaneQueue`), which the
   * harness submits at its next turn boundary. `sendId` is the send row's id: a message long enough to go by file is
   * written to `channel/queued-<sendId>.md`, the name the app reads the send back by, and the pane is typed its pointer.
   * Answers what the pane proved, or `undefined` when NOTHING was typed because the harness answered
   * `plugin_unavailable`: the runner cannot queue, or a long message's file could not be written (no session folder
   * bound, or the write failed). Throws exactly as {@link deliver} does.
   */
  queue(text: string, sendId: string, plain?: boolean): Promise<QueueOutcome | undefined>;
  /**
   * One look at the pane through the SAME open of the ferret's terminal the typing will use (so a look is not another
   * open). `undefined` when the runner cannot look or the pane cannot be read: the terminal's own checks then decide.
   */
  observe(): Promise<RunnerPaneObservation | undefined>;
  /** Presses the harness's stop under its own rule and says what it did. Throws the answer for a refusal. */
  interrupt(options?: { readonly refuseOverPrompt?: true }): Promise<TurnStopped>;
  /**
   * The send-now's stop: the harness's stop key, pressed ONLY while the pane shows active work and NEVER at an idle one
   * (Ferrets' rule for this member; the interrupt's idle rule is the person's own Stop), then a wait for the pane to come
   * back to a prompt. The CALLER reads the pane first and calls this only for a busy pane free of a prompt and of a
   * pending question. Throws the answer for a refusal (nothing pressed), and `plugin_unavailable` when the runner
   * cannot, so a send-now that cannot stop the turn types NOTHING.
   */
  stopActive(): Promise<void>;
}

/**
 * The runner failed in a way nobody could classify: keys may already have gone to the pane, so the send's fate is
 * UNCERTAIN rather than absent, and its record must stay (a withdrawal would invite a duplicate retry). `answer` is what
 * the caller is told.
 */
export class MaybeTyped extends Error {
  constructor(readonly answer: Error) {
    super(answer.message);
    this.name = 'MaybeTyped';
  }
}

/**
 * The pane never came to a prompt because the agent is still working on its turn: NOTHING was typed, proven, so the
 * caller may put the message in the harness's own queue instead (today's busy path). `answer` is what the caller is
 * told when it does not.
 */
export class PaneBusy extends Error {
  constructor(readonly answer: Error) {
    super(answer.message);
    this.name = 'PaneBusy';
  }
}

/**
 * The message WAS typed and nothing proved it landed (Ferrets' `HarnessUnconfirmed`). Neither a refusal nor a failure:
 * the record stays, settled as unaccounted, and the answer names the send so the person can act on exactly it.
 */
export class Unconfirmed extends Error {
  constructor(readonly stranded: boolean) {
    super(stranded ? STRANDED_SENTENCE : UNCONFIRMED_SENTENCE);
    this.name = 'Unconfirmed';
  }
}

/** Said when this daemon's Ferrets offers no harness seam (it is optional on the port). */
const SEAM_OFF =
  "Ferrets does not offer a way to reach this ferret's terminal, so Conversation cannot type into it yet.";

/** A harness refusal, in the words and status today's send routes give for that case. */
export function refusalAnswer(refusal: HarnessRefusal, noPane: string): Error {
  switch (refusal.refused) {
    case 'no_pane':
      return new SessionSendError('refused', noPane);
    case 'plugin_unavailable':
      return new ApiError(503, "the runner that owns this ferret's terminal is off", 'plugin_unavailable');
    default:
      return new ApiError(409, REFUSAL_SENTENCES[refusal.refused], refusal.refused);
  }
}

/** A refused stop, in its own words where the pane is there and only would not hold still (a send-now's, unless told). */
export function stopAnswer(refusal: HarnessStopRefusal, noPane: string, moved = SEND_NOW_MOVED): Error {
  if (refusal.refused === 'pane_moved') return new SessionSendError('refused', moved);
  if (refusal.refused === 'turn_runs') return new SessionSendError('refused', SEND_NOW_RUNS);
  return refusalAnswer(refusal, noPane);
}

/**
 * The agent's composer could not be read to prove it empty, so NOTHING was typed (Ferrets' `composer_unreadable`).
 * Still the route's 409 `send_refused` wherever it is thrown on, but its own class, because a send must not be DROPPED
 * for it: the typing send keeps such a message open for the tracker, which types it once the box reads clear.
 */
export class UnreadableComposer extends SessionSendError {
  constructor() {
    super('refused', composerUnreadableRefusal().message);
  }
}

/** Said when a person is typing in the pane: the daemon's own write waits for their quiet. */
export const TYPING_HELD_SENTENCE = "a person is typing in the ferret's terminal";

/**
 * A person is typing in the pane, so NOTHING was typed or pressed and the same write may go again. Like
 * {@link UnreadableComposer} a send is not DROPPED for it: the typing send keeps it open as `untyped`.
 */
export class TypingHeld extends SessionSendError {
  constructor() {
    super('refused', `${TYPING_HELD_SENTENCE}, so nothing was typed; it is typed once they stop`);
  }
}

/**
 * The ferret is holding an unanswered structured question, so NOTHING was typed (`authorizeSend`'s refusal, the same
 * sentence). Its own class because a queued message must WAIT for the answer, not fail: the question can open after the
 * queue's look and before the send path's own check, and the queue retries it once the question is answered.
 */
export class QuestionPending extends SessionSendError {
  constructor(message: string) {
    super('refused', message);
  }
}

/**
 * {@link authorizeSend} for a typing send: every other refusal is thrown as it is, and a refusal for the pending question
 * ALONE is thrown as {@link QuestionPending}, which the queue waits on.
 */
export function authorizeOrAwaitQuestion(target: SendTarget): void {
  authorizeSend({ ...target, pendingQuestion: undefined }, []);
  try {
    authorizeSend(target, []);
  } catch (error) {
    throw error instanceof SendRefused ? new QuestionPending(error.message) : error;
  }
}

/**
 * THE TYPING HOLD AT THE WRITE BOUNDARY (owner idea A563): one fresh look, and the ONE common policy ({@link
 * heldForTyping}), run immediately before a key, a paste or an Enter of the daemon's own reaches the pane, after every
 * readiness wait that came before it. A person's own write (`human`) is never held, and a pane that cannot be read
 * decides nothing here: the terminal's own checks do. `refusal` is the failure the caller reads as "wait and go again".
 */
export async function yieldToTyping(
  look: () => Promise<Parameters<typeof heldForTyping>[0] | undefined>,
  sender: SendSenderKind,
  refusal: () => Error = () => new TypingHeld(),
): Promise<void> {
  if (sender === 'human') return;
  const pane = await look().catch(() => undefined);
  if (pane !== undefined && heldForTyping(pane, sender)) throw refusal();
}

/**
 * Every delivery failure Ferrets can answer, as the send routes answer it (today's `sendRefusal` over the classes these
 * replace): typed and not proven is {@link Unconfirmed} (409 `send_unconfirmed`, record kept); a pane that never came
 * to a prompt or a composer that could not be read is 409 `send_refused` (nothing typed); a composer that held the
 * person's own text is 409 `composer_occupied` with that draft, and the draft goes nowhere else; any other refusal is
 * {@link refusalAnswer}'s. Exhaustive: a new kind in Ferrets' taxonomy does not compile until it is answered here.
 */
export function deliveryAnswer(ferret: string, failure: HarnessDeliveryFailure): Error {
  if ('unconfirmed' in failure) return new Unconfirmed(failure.stranded);
  switch (failure.refused) {
    case 'not_ready':
      return new SessionSendError('refused', NOT_READY_SENTENCES[failure.why]);
    case 'composer_occupied': {
      const refusal = composerOccupiedRefusal(failure.draft);
      return new SessionSendError('refused', refusal.message, refusal.draft);
    }
    case 'composer_unreadable':
      return new UnreadableComposer();
    default:
      return refusalAnswer(failure, `session ${ferret} has no live agent to type into; revive it first`);
  }
}

/** A rejection is a failure nobody could classify: what reached the pane is uncertain, so the record stays. */
const uncertain = (error: unknown): never => {
  // The typing hold ran before any key: nothing reached the pane, so this is no uncertainty.
  if (error instanceof TypingHeld) throw error;
  throw new MaybeTyped(
    error instanceof ApiError || error instanceof SessionSendError
      ? error
      : new SessionSendError('failed', error instanceof Error ? error.message : String(error)),
  );
};

/**
 * Whether this ferret is ARCHIVED: stopped, and gone from the live list, though it is still read by its id. Opening its `harness`
 * counts as a write and brings it back, so a look that writes nothing asks here first: it reads the transcript through `reading`
 * and has no pane to look at. Without that a message still watched keeps its ferret from ever staying archived, or being deleted.
 */
export async function isArchivedFerret(ferrets: Pick<FerretsApi, 'get' | 'list'>, ferret: FerretId): Promise<boolean> {
  const known = await ferrets.get(ferret);
  if (known?.state !== 'stopped' || known.machine !== undefined) return false;
  return !(await ferrets.list({ state: 'stopped' })).some(held => held.id === ferret);
}

export function terminalSeam(ferrets: Pick<FerretsApi, 'harness'>): TerminalSeam {
  /** The ferret's harness, or the answer for why there is none. */
  const open = async (ferret: string): Promise<FerretHarness> => {
    if (ferrets.harness === undefined) throw new ApiError(503, SEAM_OFF, 'plugin_unavailable');
    const id = tryParseSessionId(ferret);
    const harness = id === undefined ? undefined : await ferrets.harness(id);
    if (harness === undefined) throw new SessionSendError('not_found', `session not found: ${ferret}`);
    return harness;
  };
  return {
    bind: async (ferret, sender = 'human') => {
      const harness = await open(ferret);
      const look = async (): Promise<RunnerPaneObservation | undefined> => {
        const seen = await harness.observe?.().catch(() => undefined);
        return seen?.ok === true ? seen.value : undefined;
      };
      return {
        deliver: async text => {
          // After the readiness wait, immediately before the first key: a hold that began meanwhile is not missed.
          const beforeWrite = async (): Promise<void> => await yieldToTyping(look, sender);
          const delivered = await harness.deliver({ text, beforeWrite }).catch(uncertain);
          if (delivered.ok) return delivered.value;
          const answer = deliveryAnswer(ferret, delivered.error);
          const busy = 'refused' in delivered.error && delivered.error.refused === 'not_ready';
          throw busy && delivered.error.why === 'busy' ? new PaneBusy(answer) : answer;
        },
        queue: async (text, sendId, plain) => {
          await yieldToTyping(look, sender);
          const queued = await harness
            .queue(text, { sendId, ...(plain === true ? { plain: true as const } : {}) })
            .catch(uncertain);
          if (queued.ok) return queued.value;
          if ('refused' in queued.error && queued.error.refused === 'plugin_unavailable') return undefined;
          throw deliveryAnswer(ferret, queued.error);
        },
        observe: look,
        stopActive: async () => {
          const stopped = await harness.stopActive?.();
          if (stopped === undefined)
            throw new ApiError(503, "the runner that owns this ferret's terminal is off", 'plugin_unavailable');
          // A send's own no-pane words (nothing was typed or pressed), not the interrupt's.
          if (!stopped.ok)
            throw stopAnswer(stopped.error, `session ${ferret} has no live agent to type into; revive it first`);
        },
        interrupt: async options => {
          const interrupted = await harness.interrupt(options);
          if (!interrupted.ok) throw stopAnswer(interrupted.error, INTERRUPT_NO_PANE, STOP_MOVED);
          return {
            pressed: interrupted.value.pressed,
            ...(interrupted.value.working === undefined ? {} : { working: interrupted.value.working }),
            ...(interrupted.value.questionOpen === true ? { questionOpen: true as const } : {}),
            ...(interrupted.value.turn === undefined ? {} : { turn: interrupted.value.turn }),
          };
        },
      };
    },
  };
}

import type { QueuedMessage, QueuedMessageState, QueueWaitReason } from '../../wire-send.ts';
import type { SendFate, SendSenderKind } from '../../stores.ts';
import type { SendPaneObservation, SendTarget } from '../send/types.ts';

/**
 * WHEN A QUEUED MESSAGE MAY GO, and where one already handed over stands — the pure half of delivery.
 *
 * THE OWNER'S RULE (2026-10-30): "it should submit even if a conversation is working. Ready just means
 * the input box is empty." So a message is held only for what would make typing wrong — a draft in the
 * box, a question or dialog on screen, a session still starting — never because a turn is running: the
 * harness queues text typed mid-turn itself. The one exception is a harness that would not start such a message before the
 * turn ends and holds it after a stop (`waitsForTurn`, Codex): there the message waits here and goes in when the turn is over.
 */

/** What delivery reads of a session before it types: its record, its pane, and whether it is starting. */
export interface DeliveryView {
  readonly target: SendTarget;
  readonly pane: SendPaneObservation;
  readonly launching: boolean;
  /** The ferret's harness sends a message to a BUSY pane with a send-now chord (Claude Code), so a flurry is coalesced. */
  readonly sendsNow?: boolean | undefined;
  /**
   * The ferret is at work and its harness starts a handed message only after the turn, and none after a turn that was cut off
   * (Codex): handed over now, it would sit there after a stop, and every later message would wait behind it.
   */
  readonly waitsForTurn?: boolean | undefined;
  /** The ferret rests after a turn that was cut off, and its harness starts nothing it still holds until something is typed (Codex). */
  readonly queueShut?: boolean | undefined;
  /** The owner stopped this ferret's turn: until then (epoch ms) their next words go before anyone else's. */
  readonly ownerFirstUntil?: number | undefined;
}

/**
 * THE TYPING HOLD (owner idea A563): a person pressed a key in this pane a moment ago, so every write that is not the
 * person's own waits for the quiet. The person's keys and the person's own sends are never held. ONE predicate, read by
 * the queue's look, the send path's pane check and the tracker's retype, beside the draft guard it extends.
 */
export function heldForTyping(pane: Pick<SendPaneObservation, 'typing'>, sender: SendSenderKind): boolean {
  return pane.typing === true && sender !== 'human';
}

/** Whose write a typing send is, for the typing hold: a person's own carries no flag and no sender session. */
export function typingSenderOf(request: {
  readonly senderSessionId?: string | undefined;
  readonly by?: unknown;
  readonly warden?: boolean | undefined;
  readonly agenda?: boolean | undefined;
  readonly loops?: boolean | undefined;
  readonly board?: boolean | undefined;
  readonly notice?: boolean | undefined;
  readonly monitor?: boolean | undefined;
}): SendSenderKind {
  if (request.senderSessionId !== undefined) return 'agent';
  // A part of Ferretry that sends in the owner's name (`by.kind === 'owner'`: Board, Asks…) is a person's send for this hold, as it always was.
  return (request.by !== undefined && (request.by as { readonly kind?: unknown }).kind !== 'owner') ||
    request.warden ||
    request.agenda ||
    request.loops ||
    request.board ||
    request.notice ||
    request.monitor
    ? 'daemon'
    : 'human';
}

/**
 * Why nothing may be typed into this session now, or `undefined` when its input box is free. `sender` is whose
 * message it is, which only the typing hold reads: a person's own is never held for typing.
 *
 * A stopped session is NOT held: the send path revives it with the message as its first turn, exactly as
 * a person's send to it does today. A pane that cannot be read is the caller's to say (`unreadable`).
 * `now`: the message stops the running turn itself, so it never waits for that turn's end.
 */
export function reasonForWaiting(
  view: DeliveryView,
  sender: SendSenderKind = 'human',
  now = false,
): QueueWaitReason | undefined {
  if (view.launching) return 'launching';
  if (view.target.pendingQuestion !== undefined) return 'question';
  if (!view.pane.alive || view.pane.dead) return undefined;
  // The harness is compacting its context: a typed message must wait for it, not ride the busy turn's own queue.
  if (view.pane.compacting === true) return 'compacting';
  if (view.pane.blockingPrompt !== undefined) return 'dialog';
  // Codex is holding an earlier submission until its startup ends: the pane is still starting, whatever the
  // composer shows.
  if (view.pane.startupParked === true) return 'launching';
  if (view.pane.draft !== undefined && view.pane.draft.trim() !== '') return 'draft';
  if (heldForTyping(view.pane, sender)) return 'typing';
  if (view.waitsForTurn === true && !now) return 'busy';
  return undefined;
}

/**
 * Whose text a composer holding a "draft" is (B144): nobody's any more (`clear` — it was ours, and an Enter
 * took it), a person's (`foreign`), or a send of this session's own the daemon typed and could not get
 * submitted (`stuck`), with whether an Enter was tried on it this time.
 */
export type OwnDraft =
  | { readonly kind: 'clear' }
  | { readonly kind: 'foreign' }
  | { readonly kind: 'stuck'; readonly sendId: string; readonly tried: boolean };

/** What one hand-over to the send path did. */
export type HandOver =
  /** The pane proved it: submitted as a turn, or held in the harness's own queue. */
  | { readonly kind: 'landed' }
  /** Keys went to the pane and nothing has proven where they went yet; the send ledger will. */
  | { readonly kind: 'unproven' }
  /**
   * Nothing was typed, and this is why: the message waits again. `untilPrompt` marks a pane that never came to
   * a prompt (&B153): handing it over again before one shows only waits out the same readiness window.
   */
  | { readonly kind: 'refused'; readonly reason: QueueWaitReason; readonly untilPrompt?: true }
  /** Nothing was typed, and nothing will change that by waiting. */
  | { readonly kind: 'failed'; readonly failure: string };

/** One move a message makes, with the failure it carries when it fails. */
export interface QueueMove {
  readonly state: QueuedMessageState;
  readonly failure?: string;
}

const NEVER_REACHED = 'it never reached the agent';

/**
 * The moves that bring a message handed to the send path up to what the send ledger now proves.
 *
 * The ledger is keyed by the message's own id, so its fate IS this message's: `queued` (held in the
 * harness's queue) is delivered, `delivered` (a user record in the transcript) is read. A message
 * `typing` with no ledger record, or a withdrawn one, never had a key typed — a daemon that stopped
 * between the two writes — and simply waits again. Nothing here ever types it again: a fate that cannot
 * say whether it landed is `unconfirmed`, never a failure, and a later proof still moves it on: that it arrived,
 * or that it never did.
 */
export function movesFrom(message: QueuedMessage, fate: SendFate | undefined): readonly QueueMove[] {
  if (message.state === 'typing') {
    switch (fate) {
      case undefined:
      case 'withdrawn':
        return [{ state: 'queued' }];
      case 'accepted':
        return [];
      case 'queued':
        return [{ state: 'delivered' }];
      case 'delivered':
        return [{ state: 'delivered' }, { state: 'read' }];
      case 'timed_out':
        return [{ state: 'failed', failure: NEVER_REACHED }];
      case 'unaccounted':
        // May have landed: the owner read "✗ failed, may have reached" for a message the agent had.
        return [{ state: 'unconfirmed' }];
      case 'cancelled':
        return [{ state: 'failed', failure: 'its send was cancelled' }];
    }
  }
  if (message.state === 'unconfirmed') {
    if (fate === 'timed_out') return [{ state: 'failed', failure: NEVER_REACHED }];
    return fate === 'delivered' ? [{ state: 'read' }] : fate === 'queued' ? [{ state: 'delivered' }] : [];
  }
  if (message.state !== 'delivered') return [];
  // Taken into the harness's queue, and then proven never sent from there (its agent ended first).
  if (fate === 'timed_out') return [{ state: 'failed', failure: NEVER_REACHED }];
  return fate === 'delivered' ? [{ state: 'read' }] : [];
}

import type { InteractionMode } from '../../ferret-types.ts';
import { isAutomatic } from '../../automatic-message.ts';
import type { PeerMessageLabel } from '../../peer-messages.ts';
import type { QueuedMessage } from '../../wire-send.ts';
import { laneOf } from './lane.ts';
import type { SendSenderKind } from '../../stores.ts';
import { routeSend } from '../send/policy.ts';
import { type SendPaneObservation, type SendTarget, TERMINAL_SEND_STATUSES } from '../send/types.ts';
import type { QueueCoalesceSettings } from './settings.ts';

/**
 * WHO GOES FIRST. A person's message is delivered before any ferret's, and a ferret's before the daemon's;
 * within one sender kind, in the order they were accepted. On 2026-10-30 the owner's message waited behind
 * nine Warden notices typed into the same pane; under this order it would have gone first.
 */
const SENDER_RANK: Readonly<Record<SendSenderKind, number>> = { human: 0, agent: 1, daemon: 2 };

/** A script's message goes as the owner's do, at once and alone, but behind every one the owner typed. */
const rankOf = (message: Pick<QueuedMessage, 'sender' | 'by'>): number =>
  SENDER_RANK[message.sender] + (isAutomatic(message.by) ? 0.5 : 0);

/**
 * A daemon notice to an INTERACTIVE session is never typed into it: that session is the owner's own chat,
 * where a notice lands in the middle of their conversation, or sits unsent in its composer ahead of what
 * they type. It belongs on the session's board, not in its queue's delivery order.
 */
export function boardOnly(message: Pick<QueuedMessage, 'sender'>, mode: InteractionMode): boolean {
  return message.sender === 'daemon' && mode === 'interactive';
}

/** The `queued` messages that may be typed into a session of this mode, in the order they are to go. */
export function deliveryOrder(messages: readonly QueuedMessage[], mode: InteractionMode): readonly QueuedMessage[] {
  const accepted = new Map(messages.map((message, index) => [message.id, index]));
  return messages
    .filter(message => message.state === 'queued' && !boardOnly(message, mode))
    .toSorted(
      (left, right) =>
        rankOf(left) - rankOf(right) ||
        Date.parse(left.enqueuedAt) - Date.parse(right.enqueuedAt) ||
        (accepted.get(left.id) ?? 0) - (accepted.get(right.id) ?? 0),
    );
}

/** What a ferret's message IS for delivery, once the live state of its receiver is read. */
export type EffectiveLabel = PeerMessageLabel;

/** Whether a ferret's message answers a question its receiver is parked on (the same test as the banner's `reply`). */
function answersWait(message: QueuedMessage, target: SendTarget): boolean {
  return target.waiting?.peer !== undefined && target.waiting.peer === message.from;
}

/**
 * Whether a ferret's message goes as URGENT only because it answers what its receiver waits on: its lane is
 * action or fyi and the kill switch is on. The row keeps that lane and gains `promoted: urgent`.
 */
export function promotedToUrgent(
  message: QueuedMessage,
  target: SendTarget,
  settings: Pick<QueueCoalesceSettings, 'coalesce'>,
): boolean {
  const lane = message.lane ?? laneOf(message);
  return settings.coalesce && (lane === 'action' || lane === 'fyi') && answersWait(message, target);
}

/**
 * How a ferret's message is to be treated NOW, from the lane stored when it was accepted (never worked out
 * again): the urgent lane (a blocker, an interrupt `--now`, a question), the answer its receiver is parked on
 * (a promotion) and every message while the kill switch is off all go at once — a question is never held, as
 * news or to be combined. An old line with no lane has it derived once.
 */
export function effectiveLabel(
  message: QueuedMessage,
  target: SendTarget,
  settings: Pick<QueueCoalesceSettings, 'coalesce'>,
): EffectiveLabel {
  const lane = message.lane ?? laneOf(message);
  if (!settings.coalesce || lane === 'urgent' || promotedToUrgent(message, target, settings)) return 'blocker';
  return lane === 'fyi' ? 'fyi' : 'action';
}

/** Whether the receiver ended a turn after this message arrived. A turn end BEFORE it does not count. */
function turnEndedSince(message: QueuedMessage, target: SendTarget): boolean {
  return (
    target.turnState === 'your-turn' &&
    target.turnStateAt !== undefined &&
    Date.parse(target.turnStateAt) > Date.parse(message.enqueuedAt)
  );
}

/** Whether a ferret's message may go now: a blocker always, an action at its hold, an FYI at a turn end or its cap. */
function isDue(message: QueuedMessage, label: EffectiveLabel, target: SendTarget, now: number): boolean {
  if (label === 'blocker') return true;
  const expired = message.holdUntil === undefined || now >= Date.parse(message.holdUntil);
  return label === 'fyi' ? expired || turnEndedSince(message, target) : expired;
}

/**
 * The instant a message BECAME due (epoch ms), for a message `isDue` says is due: its enqueue time for the owner's and
 * for a blocker, the end of its hold for an action, the earlier of the hold's end and the turn end for an FYI. A flurry's
 * window opens then, not when the message was merely accepted.
 */
function dueAt(message: QueuedMessage, label: EffectiveLabel, target: SendTarget): number {
  const accepted = Date.parse(message.enqueuedAt);
  if (message.sender === 'human' || label === 'blocker') return accepted;
  const holdEnd = message.holdUntil === undefined ? accepted : Math.max(accepted, Date.parse(message.holdUntil));
  return label === 'fyi' && turnEndedSince(message, target)
    ? Math.min(holdEnd, Date.parse(target.turnStateAt as string))
    : holdEnd;
}

/** What the deliverer does next with a session's queue. */
export type DeliveryPlan =
  /** One message, alone, under its own id. */
  | { readonly kind: 'single'; readonly message: QueuedMessage }
  /** Two or more ferret messages as ONE turn, oldest first. */
  | { readonly kind: 'batch'; readonly members: readonly QueuedMessage[] }
  /**
   * Nothing goes yet. `until` is when the earliest hold ends; without one only a state change frees it.
   */
  | { readonly kind: 'hold'; readonly until?: string };

/** What `planDelivery` reads of the session: its record, and — for a flurry to a busy pane — its pane and its harness. */
export interface PlanView {
  readonly target: SendTarget;
  readonly pane?: SendPaneObservation | undefined;
  readonly sendsNow?: boolean | undefined;
  readonly waitsForTurn?: boolean | undefined;
  readonly queueShut?: boolean | undefined;
  readonly ownerFirstUntil?: number | undefined;
}

/** Every status from which an FYI alone must not revive the session. */
const isStopped = (target: SendTarget): boolean => TERMINAL_SEND_STATUSES.has(target.status);

/**
 * A FLURRY TO A BUSY PANE THAT IS SENT TO WITH A SEND-NOW CHORD (Claude Code: `C-x C-s` cuts the running turn and submits),
 * where every send cuts the turn, so N quick messages would cut it N times. The first message that is due (any message of
 * the owner's; a ferret's that its label lets go) starts a window of `sendNowWindowMs`; when it ends, EVERY message of the
 * owner's and ferrets' that is waiting goes as ONE turn, in the order they arrived (up to `batchMax`; the rest follow as the
 * next turn). A daemon notice is never part of it. `undefined` when none of that applies: the pane is idle (a plain submit),
 * the harness does not send now, the kill switch is off, or nothing waiting is due.
 */
function flurryPlan(
  messages: readonly QueuedMessage[],
  waiting: readonly QueuedMessage[],
  view: PlanView,
  instant: number,
  settings: QueueCoalesceSettings,
): DeliveryPlan | undefined {
  if (!settings.coalesce || settings.sendNowWindowMs <= 0 || view.sendsNow !== true || view.pane === undefined)
    return undefined;
  if (routeSend(view.target, view.pane) !== 'busy') return undefined;
  const arrival = new Map(messages.map((message, index) => [message.id, index]));
  // A script's message shares a turn with other scripts' alone: each opens with its own line, and nothing says where the last one ends, so words the
  // owner typed behind it would be read as the script's.
  const others = waiting.filter(message => message.sender !== 'daemon' && !isAutomatic(message.by));
  const riders = (others.length > 0 ? others : waiting.filter(message => isAutomatic(message.by))).toSorted(
    (left, right) =>
      Date.parse(left.enqueuedAt) - Date.parse(right.enqueuedAt) ||
      (arrival.get(left.id) ?? 0) - (arrival.get(right.id) ?? 0),
  );
  const due = riders.filter(
    message =>
      message.sender === 'human' ||
      isDue(message, effectiveLabel(message, view.target, settings), view.target, instant),
  );
  if (due.length === 0) return undefined;
  const until =
    Math.min(
      ...due.map(message =>
        message.sender === 'human'
          ? Date.parse(message.enqueuedAt)
          : dueAt(message, effectiveLabel(message, view.target, settings), view.target),
      ),
    ) + settings.sendNowWindowMs;
  if (instant < until) return { kind: 'hold', until: new Date(until).toISOString() };
  // The cutoff is exact: what arrived after the window ended starts the NEXT window.
  const members = riders
    .filter(message => Date.parse(message.enqueuedAt) <= until)
    .slice(0, Math.max(1, settings.batchMax));
  const [only, ...rest] = members;
  return only !== undefined && rest.length === 0 ? { kind: 'single', message: only } : { kind: 'batch', members };
}

/**
 * How long after the owner's stop everybody else's messages wait for the owner's next words. Voice stops the turn at the third word
 * and the rest is said, and Stop is pressed before the first word is typed: a ferret's letter that went in meanwhile would start a
 * whole turn of its own, and where messages wait for the turn (Codex) the owner's words would wait behind it.
 */
export const OWNER_FIRST_MS = 30_000;

/** How long a handed message may be unproven at a resting ferret whose harness's queue is shut before it counts as held in there. */
export const HELD_INSIDE_MS = 5_000;

/**
 * Whether a message in flight stops the others. Not one that sits in the harness's own shut queue (`queueShut`, Codex): it
 * starts only once something is typed, so the next message has to go, and the harness then starts the held one by itself. It
 * is never handed over a second time. The wait before it counts is for a message only just typed, whose turn is about to show.
 */
function stopsTheOthers(message: QueuedMessage, view: PlanView, instant: number): boolean {
  if (message.state !== 'typing') return false;
  return view.queueShut !== true || instant - Date.parse(message.stateAt) < HELD_INSIDE_MS;
}

/** A command of the harness or a shell line: inside a joined text it would be words and no command. */
const COMMAND = /^\s*[/!]/u;

/**
 * Where messages wait for the running turn to end (`waitsForTurn`, Codex), the owner's Send now must not wait behind their own
 * earlier words: everything of theirs up to it goes as ONE turn, in the order it was written, and the turn is stopped once.
 * Commands stay out of it and keep waiting. `undefined` when nobody asked for now.
 */
function ownersUpToNow(waiting: readonly QueuedMessage[], view: PlanView): DeliveryPlan | undefined {
  if (view.waitsForTurn !== true) return undefined;
  const owners = waiting.filter(message => message.sender === 'human' && !isAutomatic(message.by));
  const last = owners.findLastIndex(message => message.interrupt === true);
  const now = owners[last];
  if (now === undefined) return undefined;
  const before = COMMAND.test(now.text) ? [] : owners.slice(0, last).filter(message => !COMMAND.test(message.text));
  return before.length === 0 ? { kind: 'single', message: now } : { kind: 'batch', members: [...before, now] };
}

/**
 * WHAT TO DELIVER NEXT, and whether to deliver yet — the one decision for a session's queue. Pure: the
 * clock and the receiver's live state come in as arguments.
 *
 *  1. A message `typing` stops everything: one is in flight at a time (but for one held in a shut queue, `stopsTheOthers`).
 *  1b. A FLURRY to a busy pane sent to with a send-now chord (`flurryPlan`): the owner's and ferrets' messages wait a
 *     short window and go as ONE turn in the order they arrived, so the running turn is cut once, not N times; every
 *     bubble still gets its own tick (`deliveredAs`). Anything else falls to the rules below.
 *  1c. The owner's Send now to a pane whose messages wait for the turn takes their earlier waiting words with it (`ownersUpToNow`).
 *  2. A person's message goes at once, alone, never combined (except in 1b and 1c) — so its bubble, its read tick and the
 *     agenda's reply stay one-to-one with what was typed.
 *  2b. After the owner's stop everybody else waits a moment for the owner's next words (`OWNER_FIRST_MS`).
 *  3. A ferret's message that is DUE (see `isDue`) flushes every pending ferret message with it, in
 *     acceptance order, up to `batchMax`: a blocker carries the actions and FYIs waiting, a due action
 *     carries the FYIs. Everything within the window of the first rides in one turn.
 *  4. The daemon's message (Warden, Board, Agenda) goes at once, alone, and is never held — it may pass a
 *     ferret message still being held, but never one that is due.
 *  5. Otherwise the session holds until the earliest hold ends.
 *  6. A stopped session is never started by a ferret's or the daemon's message: each goes alone, is refused at the typing
 *     send and goes back to its sender. Only a person's message (rule 2) may start it.
 */
export function planDelivery(
  messages: readonly QueuedMessage[],
  view: PlanView,
  now: string,
  settings: QueueCoalesceSettings,
): DeliveryPlan | undefined {
  if (messages.some(message => stopsTheOthers(message, view, Date.parse(now)))) return undefined;
  const waiting = deliveryOrder(messages, view.target.mode);
  const [first] = waiting;
  if (first === undefined) return undefined;
  const flurry = flurryPlan(messages, waiting, view, Date.parse(now), settings);
  if (flurry !== undefined) return flurry;
  const cut = ownersUpToNow(waiting, view);
  if (cut !== undefined) return cut;
  const human = waiting.find(message => message.sender === 'human');
  if (human !== undefined) return { kind: 'single', message: human };
  // A stopped session is never started by a message of a ferret or of the daemon, so none waits on one that would: each
  // goes alone, is refused at the typing send and goes back to its sender (a stop stays stopped).
  if (isStopped(view.target)) return { kind: 'single', message: first };

  const instant = Date.parse(now);
  if (view.ownerFirstUntil !== undefined && instant < view.ownerFirstUntil)
    return { kind: 'hold', until: new Date(view.ownerFirstUntil).toISOString() };
  const ferrets = waiting
    .filter(message => message.sender === 'agent')
    .map(message => ({ message, label: effectiveLabel(message, view.target, settings) }));
  if (ferrets.some(entry => isDue(entry.message, entry.label, view.target, instant))) {
    // The kill switch is today's queue: one turn per message.
    const retry = ferrets.findIndex(entry => entry.message.retryOf !== undefined);
    const maximum = settings.coalesce ? Math.max(1, settings.batchMax) : 1;
    const members = ferrets.slice(0, retry < 0 ? maximum : Math.min(maximum, Math.max(1, retry)));
    const flushed = members.map(entry => entry.message);
    const [only, ...rest] = flushed;
    return only !== undefined && rest.length === 0
      ? { kind: 'single', message: only }
      : { kind: 'batch', members: flushed };
  }

  const daemon = waiting.find(message => message.sender === 'daemon');
  if (daemon !== undefined) return { kind: 'single', message: daemon };
  const until = ferrets
    .flatMap(entry => (entry.message.holdUntil === undefined ? [] : [entry.message.holdUntil]))
    .toSorted((left, right) => Date.parse(left) - Date.parse(right))[0];
  return { kind: 'hold', ...(until === undefined ? {} : { until }) };
}

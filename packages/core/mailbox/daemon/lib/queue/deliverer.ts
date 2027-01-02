import type { QueuedMessage, QueueWaitReason } from '../../../contract/index.ts';
import type { ClockPort, SerialExecutor } from '../../../contract/index.ts';
import type { SessionId } from '../../../contract/index.ts';
import type { SendScheduler } from '../delivery/tracker.ts';
import type { LedgerFate as SendFate } from '../../../contract/index.ts';
import {
  type DeliveryView,
  type HandOver,
  movesFrom,
  type OwnDraft,
  reasonForWaiting,
} from '../../../contract/index.ts';
import type { QueueEvent } from '../../../contract/index.ts';
import { deliveryOrder, planDelivery, promotedToUrgent, TERMINAL_SEND_STATUSES } from '../../../contract/index.ts';
import type { SessionQueueStore } from '../../../contract/index.ts';
import { defaultQueueCoalesceSettings, type QueueCoalesceSettings } from '../../../contract/index.ts';

/**
 * THE ONE OWNER OF DELIVERY for a session's queue: it decides WHEN a message goes and IN WHAT ORDER, and
 * hands each one, under its own id, to the tracked send path that knows HOW to type into a harness and
 * keep the session's turn record straight.
 *
 * ONE AT A TIME. A message is marked `typing` on disk BEFORE it is handed over, and nothing else is handed
 * over while one is. A daemon that dies in between leaves a `typing` message, and the send ledger — keyed
 * by the same id — says on the next look whether a key ever went: no record means none did, and it waits
 * again; a record says where it went. Nothing is ever typed twice on a guess. A record still `accepted` long
 * after its hand-over is the send tracker's to settle, and the tracker is asked to look (`recheckMs`).
 *
 * EVENT-DRIVEN. A session is looked at when a message is enqueued, when its state document changes (a
 * turn moving, a dialog opening), and — while something in it is still waiting or unproven — again after
 * `lookMs`, since a person clearing a draft writes nothing the daemon hears. A session with nothing open
 * is not looked at at all.
 *
 * BOTH HARNESSES, ONE RULE. Claude Code holds text typed mid-turn in its own queue, which the pane shows,
 * so the hand-over is proven at once. Codex steers it straight into the running turn and shows nothing
 * (measured on 0.163), so the hand-over is unproven: the message stays `typing`, nothing else is typed
 * behind it, and Codex's transcript — through the send ledger — moves it on within seconds.
 */

/**
 * What one hand-over carries: ONE queued message, or several ferret messages delivered as one turn.
 *
 * `sendId` is the id the send ledger records the delivery under — the OLDEST member's own id, so the
 * ledger row, `fy send --wait` for that id and every consumer keyed by it work as they always did. A single
 * message is a delivery of one member whose `sendId` is its own id.
 */
export interface QueueDelivery {
  readonly sendId: string;
  /** Oldest first, in acceptance order. Never empty; two or more are all a ferret's. */
  readonly members: readonly QueuedMessage[];
}

/** The send path, as delivery uses it. */
export interface QueueTransport {
  /**
   * Hands one delivery to the pane under `delivery.sendId`; says what the pane proved.
   *
   * This is the ONE place queued messages become a delivery: the banner, the combined format, the
   * direct-or-turn-file rule (`isDirectSend`) and the landing proof all sit behind it. The outcome applies
   * to EVERY member.
   */
  handOver(id: SessionId, delivery: QueueDelivery): Promise<HandOver>;
  /** Where a message handed over before now stands, per the send ledger; `undefined` when it never got there. */
  fate(id: SessionId, messageId: string): Promise<SendFate | undefined>;
  /** Whether the ledger holds this message as one NOTHING was ever typed for: it cannot have arrived. */
  neverTyped(id: SessionId, messageId: string): Promise<boolean>;
  /**
   * The composer holds text: finishes it when it is a send of this session's own left unsubmitted — one
   * verified, counted Enter — and says whose it is (`OwnDraft`).
   */
  clearOwnDraft(id: SessionId): Promise<OwnDraft>;
  /** Whether the last message typed here was never shown in the box: {@link clearOwnDraft} then says whether it may still come. */
  typedUnshown(id: SessionId): boolean;
  /** Whether a delivery that asks for the running turn to be stopped (`--now`) may stop it: only then need it not wait for it. */
  mayStop(id: SessionId, delivery: QueueDelivery): Promise<boolean>;
  /**
   * Has the send tracker look at this session's sends now: the one look that can prove where an `accepted`
   * hand-over went, and type it again once it is proven absent. The look keeps every rule it always has.
   */
  recheck(id: SessionId): Promise<void>;
}

export interface QueueDeliveryPorts {
  readonly store: SessionQueueStore;
  /** The queue's own per-session lock, never the send path's: the hand-over takes that one. */
  readonly serial: SerialExecutor;
  readonly clock: ClockPort;
  /** One pending look per session; scheduling again replaces it. */
  readonly scheduler: SendScheduler;
  /** The session as delivery reads it before typing. Throws when its pane cannot be read. */
  view(id: SessionId): Promise<DeliveryView>;
  readonly transport: QueueTransport;
  /** Every session this daemon holds, for the look a restart owes the messages it left open. */
  sessions(): readonly SessionId[];
  /** Waiting is a capability, not a decision: the composition root owns how this process sleeps. */
  sleep(milliseconds: number): Promise<void>;
}

export interface QueueDeliverySettings extends QueueCoalesceSettings {
  /** How soon a session with a message waiting or unproven is looked at again. */
  readonly lookMs: number;
  /**
   * How soon a session with a message GATED on its screen (a draft, a dialog, a question, a launch, a compaction) is
   * looked at again: a person clearing a draft writes nothing the daemon hears, so the look is what notices. One screen
   * read per gated agent per interval, and only for agents with a gated message (R6).
   */
  readonly gatedLookMs: number;
  /** After this long gated on the SAME reasons the look backs off to `lookMs`: a long wait is not worth a read a second. */
  readonly gatedBackoffAfterMs: number;
  /** How long a delivered message is watched for its read tick before the session stops being looked at. */
  readonly readWatchMs: number;
  /** Messages handed over in one look, so a long queue cannot hold the lock for ever. */
  readonly perLook: number;
  /** The longest a stopping daemon waits for the hand-overs already in flight. */
  readonly drainMs: number;
  /**
   * How long a message may sit `typing` behind an `accepted` send before the tracker is asked to look at it,
   * and how often it is asked again while it stays there (&B153).
   */
  readonly recheckMs: number;
}

export const defaultQueueDeliverySettings: QueueDeliverySettings = {
  ...defaultQueueCoalesceSettings,
  lookMs: 5_000,
  gatedLookMs: 1_000,
  gatedBackoffAfterMs: 120_000,
  readWatchMs: 60 * 60_000,
  perLook: 8,
  drainMs: 15_000,
  recheckMs: 60_000,
};

/** What a message shows when its big text was lost or damaged: it is not typed in part. */
const UNREADABLE_TEXT = 'The text of this message is missing or damaged, so it was not sent.';
/** Waits a look cannot clear sooner: the screen is unreadable (its own backoff) or the session is stopped (a state change frees it). */
const SLOW_GATES: ReadonlySet<QueueWaitReason> = new Set(['unreadable', 'stopped']);

/**
 * Why a message failed, as its sender reads it. A person's whose send was proven never typed (its ferret was stopped while
 * it waited for the screen, or every try found it absent) is told what to do: the words are kept, and may go again.
 */
const forPerson = (message: QueuedMessage, fate: SendFate | undefined, failure: string | undefined) =>
  failure !== undefined && fate === 'timed_out' && message.sender === 'human' ? `${failure}; send it again` : failure;

export class QueueDeliverer {
  /** Sessions with something open, the only ones a state change makes this look at. */
  private readonly open = new Set<SessionId>();
  /** The looks running now, which a stopping daemon waits out. */
  private readonly running = new Set<Promise<void>>();
  /** When each session's tracker was last asked to look at a hand-over stuck `accepted`. */
  private readonly rechecked = new Map<SessionId, number>();
  /**
   * Sessions whose last hand-over found no prompt: when, the reason the queue waits on meanwhile, and whether
   * the record's own readiness flag was already true at the refusal (`staleReady`) — a flag that still
   * says "ready" for a pane that showed none is the very thing that was refused, not a new prompt.
   */
  private readonly promptless = new Map<
    SessionId,
    { readonly at: number; readonly reason: QueueWaitReason; staleReady: boolean }
  >();
  /**
   * Sessions whose hand-overs the screen keeps refusing as unreadable: when the last refusal was and how many in a
   * row (&F4319). Each refused hand-over writes four lines (wait cleared, typing, queued, unreadable again), and one
   * session retried every `lookMs` for a day: 83,000 lines, read back on every look after. The first refusal is
   * tried again as soon as before; from the second in a row each wait is `lookMs`, doubling, up to `recheckMs`.
   */
  private readonly unreadable = new Map<SessionId, { readonly at: number; readonly refusals: number }>();
  /** Sessions with a message gated on its screen: the reasons it has waited on, and since when (the 1 s look's clock). */
  private readonly gated = new Map<SessionId, { readonly reasons: string; readonly since: number }>();
  /** When a flurry's window ends, per session whose last plan was to wait for it: the look the hold has to come back for. */
  private readonly windowEnds = new Map<SessionId, number>();
  private stopped = false;

  constructor(
    private readonly ports: QueueDeliveryPorts,
    private readonly settings: QueueDeliverySettings = defaultQueueDeliverySettings,
  ) {}

  /** Looks at every session once, so what a restart left open moves again. */
  async arm(): Promise<void> {
    for (const id of this.ports.sessions()) await this.look(id).catch(() => undefined);
  }

  /**
   * Starts no look again, and waits — up to `drainMs` — for the ones running to finish.
   *
   * A send now answers once its message is on disk and the deliverer types it a moment later, so a
   * daemon stopped right after a send was cutting the hand-over in half: the send ledger had the message
   * accepted and the pane never had it. A look that has begun is let finish, so what was being typed is
   * typed; one scheduled for later is the next daemon's.
   */
  async stop(): Promise<void> {
    this.stopped = true;
    this.ports.scheduler.cancelAll();
    if (this.running.size === 0) return;
    await Promise.race([Promise.allSettled([...this.running]), this.ports.sleep(this.settings.drainMs)]);
  }

  /** A message was just enqueued for this session: look now. */
  async enqueued(id: SessionId): Promise<void> {
    this.open.add(id);
    await this.look(id);
  }

  /** Something about this session changed. Looked at only when it has something open. */
  async changed(id: SessionId): Promise<void> {
    if (this.open.has(id)) await this.look(id);
  }

  /** One look at a session's queue: settle what was handed over, then hand over what may go. */
  async look(id: SessionId): Promise<void> {
    if (this.stopped) return;
    const running = this.ports.serial.run(id, async () => await this.lookLocked(id));
    this.running.add(running);
    try {
      await running;
    } finally {
      this.running.delete(running);
    }
  }

  private async lookLocked(id: SessionId): Promise<void> {
    await this.settle(id);
    let more = true;
    for (let handed = 0; more && handed < this.settings.perLook; handed += 1)
      more = await this.handOverNext(id, await this.messages(id));
    // Looked at again only for what can still move without anybody enqueueing: a message waiting for a
    // reason, one handed over and not yet proven, one delivered and not yet read — or a queue longer
    // than one look hands over — and, for a message held to combine with others, the moment its hold ends.
    // The scheduler keeps ONE pending look per session, so the soonest of the two reasons is the one asked for.
    const remaining = await this.messages(id);
    const now = Date.parse(this.ports.clock.now());
    const polls = more || remaining.some(message => this.unsettled(message));
    const holdEndsIn = this.soonest(this.earliestHold(remaining, now), this.windowEndsIn(id, now));
    const lookMs = this.lookEvery(id, remaining, now);
    if (this.stopped) return;
    if (polls || holdEndsIn !== undefined) {
      this.open.add(id);
      const delay = polls ? Math.min(lookMs, holdEndsIn ?? Infinity) : (holdEndsIn ?? lookMs);
      this.ports.scheduler.schedule(id, delay, () => void this.look(id).catch(() => undefined));
    } else this.open.delete(id);
  }

  /**
   * How soon to look again: `gatedLookMs` while a message is gated on the screen, `lookMs` otherwise and once the
   * same gate has held for `gatedBackoffAfterMs`. `unreadable` and `stopped` are not screen gates a look can clear
   * (the first has its own backoff, the second waits for a state change), so they never earn the fast look.
   */
  private lookEvery(id: SessionId, messages: readonly QueuedMessage[], now: number): number {
    const reasons = [
      ...new Set(
        messages.flatMap(message =>
          message.state === 'queued' && message.waitReason !== undefined && !SLOW_GATES.has(message.waitReason)
            ? [message.waitReason]
            : [],
        ),
      ),
    ]
      .toSorted()
      .join(',');
    if (reasons === '') {
      this.gated.delete(id);
      return this.settings.lookMs;
    }
    const last = this.gated.get(id);
    const since = last?.reasons === reasons ? last.since : now;
    if (last?.reasons !== reasons) this.gated.set(id, { reasons, since });
    return now - since >= this.settings.gatedBackoffAfterMs
      ? this.settings.lookMs
      : Math.min(this.settings.gatedLookMs, this.settings.lookMs);
  }

  /**
   * Milliseconds until the flurry window this session is waiting out ends; `undefined` when it waits on none. A window
   * whose end passed between the plan and this call is `0`, never `undefined`: that wake may be the only one, so it fires at once.
   */
  private windowEndsIn(id: SessionId, now: number): number | undefined {
    const ends = this.windowEnds.get(id);
    return ends === undefined ? undefined : Math.max(0, ends - now);
  }

  private soonest(left: number | undefined, right: number | undefined): number | undefined {
    return left === undefined || right === undefined ? (left ?? right) : Math.min(left, right);
  }

  /** Milliseconds until the soonest hold on a still-waiting ferret message ends; `undefined` when none is held. */
  private earliestHold(messages: readonly QueuedMessage[], now: number): number | undefined {
    // A hold already over is not a reason to wake: that message is waiting on something else, which has its own.
    const ends = messages
      .flatMap(message =>
        message.state === 'queued' && message.sender === 'agent' && message.holdUntil !== undefined
          ? [Date.parse(message.holdUntil) - now]
          : [],
      )
      .filter(remaining => remaining > 0);
    return ends.length === 0 ? undefined : Math.min(...ends);
  }

  /** Brings every message already handed over up to what the send ledger proves. */
  private async settle(id: SessionId): Promise<void> {
    let stalled = false;
    let stopped: boolean | undefined;
    const now = Date.parse(this.ports.clock.now());
    for (const message of await this.messages(id)) {
      if (message.state !== 'typing' && message.state !== 'delivered' && message.state !== 'unconfirmed') continue;
      // A member of a combined turn is proven by the ONE ledger record the turn was sent under.
      const sentAs = message.deliveredAs ?? message.id;
      const fate = await this.ports.transport.fate(id, sentAs);
      for (const move of movesFrom(message, fate))
        await this.move(id, message.id, move.state, forPerson(message, fate, move.failure));
      if (message.state !== 'typing' || fate !== 'accepted') continue;
      stopped ??= await this.hasStopped(id);
      // The terminal it was typed into is gone, so it holds nobody any more: it may have arrived, and its proof can still come.
      // The ledger's row is left as it is: whether it is typed again stays the tracker's alone.
      // One nothing was typed for did NOT arrive: the tracker's next look fails it, and its sender is told to send it again.
      if (stopped) {
        if (!(await this.ports.transport.neverTyped(id, sentAs))) await this.move(id, message.id, 'unconfirmed');
      } else if (now - Date.parse(message.stateAt) >= this.settings.recheckMs) stalled = true;
    }
    if (stalled) this.recheck(id, now);
    else this.rechecked.delete(id);
  }

  /** Whether the session has really ended (a stop nobody could confirm has not). One that cannot be read has not either. */
  private async hasStopped(id: SessionId): Promise<boolean> {
    return await this.ports.view(id).then(
      view => TERMINAL_SEND_STATUSES.has(view.target.status),
      () => false,
    );
  }

  /**
   * Asks the tracker to look at a hand-over that has sat `accepted` too long, at most once per `recheckMs`.
   *
   * Only the tracker moves an `accepted` send, and it moves one only when a look is scheduled for it. A
   * hand-over that threw used to schedule none, so its message sat `typing` and every message behind it
   * waited, with no reason given, until a restart or a `fy send --wait` happened to make the tracker look
   * (&B153). The look is the tracker's own: transcript proof wins, and only a send proven absent is typed
   * again. Not awaited: the tracker's look takes the send path's lock, and this look holds the queue's.
   */
  private recheck(id: SessionId, now: number): void {
    // A stopping daemon starts no tracker look: one begun now could type after the tracker was disarmed.
    if (this.stopped) return;
    const last = this.rechecked.get(id);
    if (last !== undefined && now - last < this.settings.recheckMs) return;
    this.rechecked.set(id, now);
    void this.ports.transport.recheck(id).catch(() => undefined);
  }

  /**
   * Hands over the next message when it may go; answers whether to try another in this look.
   * Holding — for a reason, or behind a message still unproven — answers `false`.
   */
  private async handOverNext(id: SessionId, messages: readonly QueuedMessage[]): Promise<boolean> {
    // Nothing waiting is nothing to read a screen for: a restart looks at every session once, and each look reads a pane.
    if (!messages.some(message => message.state === 'queued')) {
      this.windowEnds.delete(id);
      return false;
    }
    // A window end is only ever the one the plan below sets: one kept across a look that returns early (an unreadable
    // pane) would wake the session at 0 ms forever once it passed.
    this.windowEnds.delete(id);
    let view: DeliveryView;
    try {
      view = await this.ports.view(id);
    } catch {
      await this.waiting(id, messages, 'unreadable');
      return false;
    }
    // An action or fyi that answers what its receiver waits on goes as urgent: said once on the row, so the person
    // sees why it jumped ahead, and kept on it (its lane never changes).
    for (const message of messages)
      if (
        message.state === 'queued' &&
        message.promoted === undefined &&
        promotedToUrgent(message, view.target, this.settings)
      )
        await this.append(id, { v: 1, kind: 'promoted', at: this.ports.clock.now(), id: message.id, to: 'urgent' });
    const plan = planDelivery(messages, view, this.ports.clock.now(), this.settings);
    this.windowEnds.delete(id);
    if (plan === undefined) return false;
    if (plan.kind === 'hold' && plan.until !== undefined) this.windowEnds.set(id, Date.parse(plan.until));
    if (plan.kind === 'hold') {
      // Held to combine: no reason is on show; a hold's own end time is on the message (`holdUntil`) and in the send's answer.
      await this.waiting(id, deliveryOrder(messages, view.target.mode), undefined);
      return false;
    }
    const planned = plan.kind === 'single' ? [plan.message] : plan.members;
    // Only a person's own words go in while a person is typing: anything else waits for the quiet.
    const sender = planned.every(member => member.sender === 'human') ? 'human' : 'agent';
    const now = await this.stopsTurn(id, view, planned);
    let reason = reasonForWaiting(view, sender, now);
    let behind: string | undefined;
    // NEVER QUEUE BEHIND A GHOST (B144). A "draft" that is a send of this session's own, typed by the daemon
    // and never submitted, is nobody's to clear: it is finished here and the box read again. One that will
    // not leave is named, so the sender is told exactly what its message is waiting behind.
    // An EMPTY box is asked about too: a message of ours typed into it may not be drawn yet, and a second one typed behind it
    // would stand there joined to it.
    if (reason === 'draft' || (reason === undefined && this.ports.transport.typedUnshown(id))) {
      const own = await this.ports.transport.clearOwnDraft(id).catch((): OwnDraft => ({ kind: 'foreign' }));
      if (own.kind === 'stuck') {
        behind = own.sendId;
        reason = 'draft';
      }
      if (own.kind === 'clear' && reason === 'draft') {
        try {
          view = await this.ports.view(id);
        } catch {
          await this.waiting(id, messages, 'unreadable');
          return false;
        }
        reason = reasonForWaiting(view, sender, now);
      }
    }
    // A pane that never came to a prompt is not handed the message again until one shows, or `recheckMs` has
    // passed (&B153). Each hand-over holds both locks through a readiness wait of about half a minute, and the
    // queue looked again every `lookMs`: a pane that drew neither a prompt nor work looped for as long.
    if (reason === undefined) reason = this.awaitingPrompt(id, view);
    if (reason === undefined) reason = this.awaitingReadable(id);
    // A member about to be marked `typing` loses its wait with that move, so clearing it first is a line that
    // says nothing — and on a pane that keeps refusing, one more line every try.
    const handing = new Set(reason === undefined ? planned.map(member => member.id) : []);
    await this.waiting(
      id,
      deliveryOrder(messages, view.target.mode).filter(message => !handing.has(message.id)),
      reason,
      behind,
    );
    if (reason !== undefined) return false;
    // The whole text of each message is read only now, for the messages about to be typed: a big one is a file the listing
    // shows as a preview. One that cannot be read back and proved is never typed in part; it fails alone, and the look goes on.
    const members: QueuedMessage[] = [];
    for (const member of planned) {
      const text = this.ports.store.textOf === undefined ? member.text : await this.ports.store.textOf(id, member);
      if (text === undefined) await this.move(id, member.id, 'failed', UNREADABLE_TEXT);
      else members.push(text === member.text ? member : { ...member, text });
    }
    if (members.length < planned.length) return true;
    const delivery: QueueDelivery = { sendId: members[0]?.id ?? '', members };
    // Every member is `typing` under the delivery's id BEFORE anything is handed over, so a daemon that
    // dies in between leaves them all to be settled from the one ledger record — or, with none, all back.
    for (const member of members)
      await this.move(id, member.id, 'typing', undefined, members.length > 1 ? delivery.sendId : undefined);
    const outcome = await this.ports.transport.handOver(id, delivery).catch(
      (error: unknown): HandOver => ({
        kind: 'failed',
        failure: error instanceof Error ? error.message : String(error),
      }),
    );
    // A compaction ends by itself and says so on the screen: the next look (1 s) sees it, so it earns no promptless backoff.
    if (outcome.kind === 'refused' && outcome.untilPrompt === true && outcome.reason !== 'compacting')
      this.promptless.set(id, {
        at: Date.parse(this.ports.clock.now()),
        reason: outcome.reason,
        staleReady: view.target.promptReady === true,
      });
    else this.promptless.delete(id);
    if (outcome.kind === 'refused' && outcome.reason === 'unreadable')
      this.unreadable.set(id, {
        at: Date.parse(this.ports.clock.now()),
        refusals: (this.unreadable.get(id)?.refusals ?? 0) + 1,
      });
    else this.unreadable.delete(id);
    switch (outcome.kind) {
      case 'landed':
        for (const member of members) await this.move(id, member.id, 'delivered');
        return true;
      case 'unproven':
        return false;
      case 'refused':
        for (const member of members) await this.move(id, member.id, 'queued');
        await this.waiting(id, deliveryOrder(await this.messages(id), view.target.mode), outcome.reason);
        return false;
      case 'failed':
        // A hand-over that threw may still have typed: when the ledger, keyed by this id, has a record of
        // it, it stays `typing` and the next look settles it — the send path told the tracker, and a record
        // still `accepted` after `recheckMs` is put to it again. With no record nothing was typed, so it
        // fails and the next message may go.
        if ((await this.ports.transport.fate(id, delivery.sendId)) !== undefined) return false;
        for (const member of members) await this.move(id, member.id, 'failed', outcome.failure);
        return true;
    }
  }

  /**
   * Whether these messages stop the running turn themselves, so they need not wait for its end. Asked only where that is the
   * question (`waitsForTurn`): one that asked for `--now` and may not cut this ferret waits like any other.
   */
  private async stopsTurn(id: SessionId, view: DeliveryView, members: readonly QueuedMessage[]): Promise<boolean> {
    if (view.waitsForTurn !== true || !members.some(member => member.interrupt === true)) return false;
    return await this.ports.transport.mayStop(id, { sendId: members[0]?.id ?? '', members }).catch(() => false);
  }

  /** The reason a session whose last hand-over found no prompt still waits, or `undefined` once it may go. */
  private awaitingPrompt(id: SessionId, view: DeliveryView): QueueWaitReason | undefined {
    const last = this.promptless.get(id);
    if (last === undefined) return undefined;
    const { target, pane } = view;
    // The record's flag counts only as a CHANGE since the refusal: one already true then, and true still, is
    // the stale reading that was refused, and would end the backoff on the very next look. Seeing it false
    // re-arms it, so a later true is a real readiness change.
    if (target.promptReady !== true) last.staleReady = false;
    const recordReady = target.promptReady === true && !last.staleReady;
    const prompt = pane.promptReady || recordReady || !pane.alive || pane.dead;
    if (prompt || Date.parse(this.ports.clock.now()) - last.at >= this.settings.recheckMs) {
      this.promptless.delete(id);
      return undefined;
    }
    return last.reason;
  }

  /** `unreadable` while a session whose screen refused its last hand-overs is still backing off, else `undefined`. */
  private awaitingReadable(id: SessionId): QueueWaitReason | undefined {
    const last = this.unreadable.get(id);
    if (last === undefined) return undefined;
    if (last.refusals < 2) return undefined;
    const backoff = Math.min(this.settings.lookMs * 2 ** (last.refusals - 2), this.settings.recheckMs);
    return Date.parse(this.ports.clock.now()) - last.at < backoff ? 'unreadable' : undefined;
  }

  /** Says why each waiting message is waiting, writing only what changed. */
  private async waiting(
    id: SessionId,
    messages: readonly QueuedMessage[],
    reason: QueueWaitReason | undefined,
    behind?: string,
  ): Promise<void> {
    for (const message of messages) {
      if (message.state !== 'queued' || (message.waitReason === reason && message.waitBehind === behind)) continue;
      await this.append(id, {
        v: 1,
        kind: 'waiting',
        at: this.ports.clock.now(),
        id: message.id,
        ...(reason === undefined ? {} : { reason }),
        ...(reason === undefined || behind === undefined ? {} : { behind }),
      });
    }
  }

  /** Whether a message can still move without anybody enqueueing, so its session is looked at again. */
  private unsettled(message: QueuedMessage): boolean {
    if (message.state === 'typing') return true;
    if (message.state === 'queued') return message.waitReason !== undefined;
    if (message.state !== 'delivered' && message.state !== 'unconfirmed') return false;
    return Date.parse(this.ports.clock.now()) - Date.parse(message.stateAt) < this.settings.readWatchMs;
  }

  private async move(
    id: SessionId,
    messageId: string,
    state: QueuedMessage['state'],
    failure?: string,
    batch?: string,
  ): Promise<void> {
    await this.append(id, {
      v: 1,
      kind: 'moved',
      at: this.ports.clock.now(),
      id: messageId,
      state,
      ...(failure === undefined ? {} : { failure }),
      ...(batch === undefined ? {} : { batch }),
    });
  }

  private async append(id: SessionId, event: QueueEvent): Promise<void> {
    await this.ports.store.append(id, event);
  }

  private async messages(id: SessionId): Promise<readonly QueuedMessage[]> {
    return await this.ports.store.messages(id);
  }
}

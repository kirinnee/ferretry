import type { Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { SendEvidenceReading, SendEvidenceSource } from '../../../contract/index.ts';
import type { SendUnaccountedReason } from '../../../contract/index.ts';
import type { ClockPort, SerialExecutor } from '../../../contract/index.ts';
import type { SessionId } from '../../../contract/index.ts';
import { isHarnessCommand, paneAtRest, paneMidTurn, typedIntoBusyPane } from '../../../contract/index.ts';
import { readableSince, strandablePointer, strandableText } from '../../../contract/index.ts';
import {
  attemptsAllowed,
  leftTooLong,
  deadlineOf,
  isOpenSend,
  isRepairableSend,
  judgeWatchedSends,
  type SendTrackerSettings,
  type SendVerdict,
} from '../../../contract/index.ts';
import type { LedgerRecord as SendRecord } from '../../../contract/index.ts';
import {
  type SendHeldAt,
  type SendLedger,
  type SendNoticeOwed,
  type SendRepository,
  SendRetypeWithheld,
  SendDraftRefused,
  type SendPaneObservation,
  type SendTarget,
  type SendTerminal,
  type SendTracking,
  type SendSettlement,
  TERMINAL_SEND_STATUSES,
} from '../../../contract/index.ts';
import { evidenceClaims, gateProofs, type PermittedEvidence, type SendProofGate } from '../attempts/proof-gate.ts';

/**
 * Where a send WENT — the matcher the send ledger always said belonged to a monitor that did not
 * exist, so every send stayed `accepted` forever and a reader could not tell a delivered message from
 * a lost one.
 *
 * ONLY PROOF MOVES A FATE. A send becomes `queued` when the harness wrote its own queue record for it,
 * `delivered` when a user record carrying it appears in the transcript, and nothing else does either.
 * At a send's deadline the tracker looks at everything that could still be holding it — the
 * transcript's queue, the composer, the harness's visible queue — and only when ALL of them are
 * readable and empty is the send proven absent. Absent is safe to type again under the same id, so
 * the daemon does, a bounded number of times; after the last attempt the send is `timed_out`. When
 * any of them cannot be read the send is `unaccounted` instead: it may have landed, and saying
 * otherwise would invite a duplicate.
 *
 * EVENT-DRIVEN, NOT A LOOP. Nothing runs while nothing is in flight. A transport asks for one early
 * look; each look schedules the next only for a send that is still open, at that send's own
 * deadline; and a reader of the ledger asks for a look before it reads. A daemon restart re-derives
 * every in-flight send from the transcript at boot rather than re-typing anything.
 */

/** One pending look per session; scheduling again replaces it. */
export interface SendScheduler {
  schedule(id: SessionId, delayMs: number, run: () => void): void;
  cancelAll(): void;
}

/** Types a send again under its original id, or presses Enter again for its stranded pointer. */
interface SendReattempter {
  /**
   * Answers the record as it then stands — retyped, or proven `queued` when the pane showed it held.
   * Throws `SendRetypeWithheld` when the pane said not to type at all.
   */
  reattempt(id: SessionId, sendId: string, expected: Pick<SendRecord, 'attempt' | 'attemptAt'>): Promise<SendRecord>;
  /**
   * One more verified Enter for this send's own pointer, still typed in the composer. Answers the
   * record as it then stands; every condition is the implementer's to re-check under its lock.
   */
  resubmit(id: SessionId, sendId: string): Promise<SendRecord | undefined>;
}

/**
 * The Claude channel as the tracker needs it. The MCP server's CLAIM (it was handed the right to push a message) is
 * never proof of arrival: only the transcript is, and `received` records that one arrived.
 */
interface SendChannelPort {
  /** When the MCP server claimed this send (epoch ms), or `undefined` when it never did (or the daemon forgot). */
  claimedAt(id: SessionId, sendId: string): number | undefined;
  /**
   * How long after sending its claim request the server may still write the message (the contract's write budget): a
   * grant is never given up on, nor its message typed, before the grant plus this plus the receipt window.
   */
  readonly writeBudgetMs: number;
  /**
   * When this daemon started holding channel state (epoch ms). A send accepted before it has a claim state the daemon
   * forgot: a grant could have been given by the process before, so it waits out the budget and the window from here.
   */
  readonly bootedAt: number;
  /** The transcript showed Claude received this send: the channel works for this ferret. */
  received(id: SessionId, sendId: string): void;
  /** The channel was marked broken (a claimed send showed no receipt): nothing more waits on it. */
  broken(id: SessionId): boolean;
  /**
   * The one fall back to typing a send whose channel delivery showed no receipt. It moves the SAME ledger row from the
   * channel to the typing path (recoverable: accepted and untyped, so the next look types it) and then tries to type it.
   * It throws only when the row could not be moved; the row is then still a channel row and the next look tries again.
   */
  fallBackToTyping(id: SessionId, record: SendRecord): Promise<void>;
}

/** Tells an agent that its message did not arrive, or that one it was told so about did after all. */
export interface SendFailureNotifier {
  notify(sender: string, recipient: SessionId, record: SendRecord): Promise<void>;
  /** The correction. Says nothing to a sender that never got the failure notice of this send. */
  arrived(sender: string, recipient: SessionId, record: SendRecord): Promise<void>;
}

/**
 * Says, out loud and once, that a send has been stuck past the limit (`stuckAlarmMs`): nothing could be typed for it,
 * because every try met a composer that could not be proven empty. The composition root decides how loud — the daemon's
 * log at warning level, and whatever reaches the person who sent it. The send itself is still tried after this.
 */
interface SendStuckAlarm {
  stuck(id: SessionId, record: SendRecord, waitedMs: number): Promise<void>;
}

/** Every session this daemon holds, for the re-derivation a restart owes its in-flight sends. */
interface SendRoster {
  sessions(): readonly SessionId[];
}

export interface SendTrackerPorts {
  readonly ledger: Pick<SendLedger, 'list' | 'settle'>;
  readonly evidence: SendEvidenceSource;
  /** Optional mixed-cohort attribution. Without it, matching and absence use their ordinary behavior. */
  readonly proofs?: SendProofGate;
  readonly terminal: Pick<SendTerminal, 'observe'> & {
    heldAt(id: SessionId, text: string, sendId: string): ReturnType<SendTerminal['heldAt']>;
    /** Absent: nobody can say, and a send is judged from the transcript and the pane alone. */
    neverSent?: SendTerminal['neverSent'];
  };
  readonly repository: Pick<SendRepository, 'read' | 'journal'>;
  readonly attempts: SendReattempter;
  readonly notifier: SendFailureNotifier;
  /** Told once when a send has been stuck past `stuckAlarmMs` (see {@link SendStuckAlarm}). */
  readonly alarm: SendStuckAlarm;
  readonly channel: SendChannelPort;
  /** Said when a look met a failure it cannot act on (ids only, never a message). Absent: nothing is said. */
  readonly warn?: (
    message: string,
    fields: Readonly<Record<string, string | number | boolean | null | undefined>>,
  ) => void;
  readonly scheduler: SendScheduler;
  readonly roster: SendRoster;
  /** Its own queue: a look reads a whole transcript and must not hold the send lock while it does. */
  readonly serial: SerialExecutor;
  readonly clock: ClockPort;
  readonly after: Clock['after'];
}

/** The background half of the tracker, as the composition root arms it. */
interface SendTrackingLoop {
  /** Re-derives every session's in-flight sends, then returns the disarm. */
  arm(): () => void;
}

const UNREADABLE: SendEvidenceReading = { readable: false, inputs: [] };

/** One look at where the pane holds a send: a place, nowhere, or a pane that could not be read. */
type PaneHold = SendHeldAt | 'nowhere' | 'unreadable';

/** How many times in a row a look that could not pay a debt schedules another, each after twice the wait before it. */
export const OWED_NOTICE_RETRY_LIMIT = 6;

export class SendTracker implements SendTracking, SendTrackingLoop {
  private readonly freshReads = new Map<SessionId, Promise<SendEvidenceReading>>();
  /** Sessions whose failure notices a look in this process could not send, so its own settling is retried too. */
  private readonly unpaid = new Set<SessionId>();
  /** Consecutive looks that left a debt unpaid, per session; the backoff and its cap. Cleared when the debt is. */
  private readonly debtLooks = new Map<SessionId, number>();
  /** When this process last pressed Enter for an unconfirmed send seen late in the composer, by send id (B187). */
  private readonly pressedAt = new Map<string, number>();
  /**
   * When a look first saw an unprovable send at a pane at rest, by send id, and the attempt it saw: another attempt starts over.
   * Gone at its proof, its settling or the next work.
   */
  private readonly restingSince = new Map<
    string,
    Pick<SendRecord, 'attempt' | 'attemptAt'> & { readonly since: number }
  >();
  /** When the look somebody asked for (`track`) is due, per session, until its timer fires. */
  private readonly askedAt = new Map<SessionId, number>();
  /** Set by a disarm: nothing is scheduled, and no scheduled look fires, until `arm` runs again. */
  private disarmed = false;

  constructor(
    private readonly ports: SendTrackerPorts,
    private readonly settings: SendTrackerSettings,
  ) {}

  track(id: SessionId): void {
    if (this.disarmed) return;
    this.askedAt.set(id, Date.parse(this.ports.clock.now()) + this.settings.firstCheckMs);
    this.scheduleLook(id, this.settings.firstCheckMs);
  }

  /**
   * A look's own next look. One timer is kept per session, so this one REPLACES a look asked for while the look ran — a
   * message it typed asks for one — and that one is then kept when it is the sooner. A look that FAILED does not come here: it
   * waits its whole minute, or a ledger that cannot be written would be tried every few seconds.
   */
  private scheduleNext(id: SessionId, delayMs: number): void {
    const asked = (this.askedAt.get(id) ?? 0) - Date.parse(this.ports.clock.now());
    this.scheduleLook(id, asked > 0 ? Math.min(delayMs, asked) : delayMs);
  }

  /** The one place a look is scheduled, so a disarmed tracker cannot be restarted by a look still in flight. */
  private scheduleLook(id: SessionId, delayMs: number): void {
    if (this.disarmed) return;
    this.ports.scheduler.schedule(id, delayMs, () => {
      this.askedAt.delete(id);
      if (!this.disarmed) void this.check(id).catch(() => undefined);
    });
  }

  /**
   * Re-derives every session's sends at boot, ONE SESSION AT A TIME.
   *
   * It used to start every session's look at once, and a look can open a transcript window hundreds of
   * megabytes back to prove a send absent: a restart over a fleet of long conversations parsed all of
   * them together on the event loop, which is exactly when a freshly started daemon most needs to
   * answer. Walking the roster in turn costs the same work spread out, with the loop free between
   * looks. A disarm stops the walk as well as the scheduled looks.
   */
  arm(): () => void {
    let armed = true;
    this.disarmed = false;
    void (async () => {
      for (const id of this.ports.roster.sessions()) {
        if (!armed) return;
        await this.check(id).catch(() => undefined);
      }
    })();
    return () => {
      armed = false;
      this.disarmed = true;
      this.ports.scheduler.cancelAll();
    };
  }

  /**
   * Looks once at one session's sends, settles what it can prove, and schedules the next look.
   *
   * A LOOK THAT THROWS STILL SCHEDULES ONE. The next look used to be scheduled only by a look that
   * finished, and every caller drops the error, so one failed read — a ledger write, a session file —
   * left every open send `accepted` with nothing ever coming back to it: the person's message read
   * "Sending" for good. The retry waits as long as a busy agent's would; the error still reaches the
   * caller.
   */
  async check(id: SessionId): Promise<void> {
    try {
      await this.ports.serial.run(id, async () => await this.checkLocked(id));
    } catch (error) {
      this.scheduleLook(id, this.settings.busyExtensionMs);
      throw error;
    }
  }

  /** Whether a look at this session could change anything, so a reader knows one is worth taking. */
  async watching(id: SessionId): Promise<boolean> {
    const now = Date.parse(this.ports.clock.now());
    // A debt is watched however old its send is: the proof-age ceilings below end a wait for PROOF, and a
    // notice that was never sent is not waiting for any.
    return (await this.ports.ledger.list(id)).some(record => owesNotices(record) || this.watches(record, now));
  }

  /**
   * Open sends, and settled-but-unproven ones for a while: one that was unconfirmed may still turn up
   * in the transcript, and the honest thing then is to say it was delivered after all.
   *
   * A REPAIRABLE one is watched for longer. A send settled unconfirmed only because its transcript
   * could not be read, and one a person cancelled while it showed as unconfirmed, were both often
   * answered by the agent anyway — the transcript simply had not been read far enough to say so.
   */
  private watches(record: SendRecord, now: number): boolean {
    if (record.held === true || record.passive === true) return false;
    if (isOpenSend(record)) return true;
    const age = now - Date.parse(record.acceptedAt);
    // Text of ours SEEN sitting in the composer stays watched past the hold ceiling (B144): a turn longer
    // than it ends with the text still there, and only a look can press its Enter or see it go.
    if (record.fate === 'unaccounted' && record.typedNotSent === true && strandableText(record) !== undefined)
      return age < this.settings.repairLimitMs;
    if (isRepairableSend(record)) return age < this.settings.repairLimitMs;
    return (record.fate === 'unaccounted' || record.fate === 'timed_out') && age < this.settings.holdLimitMs;
  }

  /**
   * The sends one look reads the transcript for. One that ended as not delivered is still looked for (its record may have been
   * misread), but not when its runner says it was never sent: no record of it can exist, and one with its words is another send's.
   */
  private async lookedFor(id: SessionId, records: readonly SendRecord[], now: number): Promise<SendRecord[]> {
    const watched = records.filter(record => this.watches(record, now));
    const never = await Promise.all(
      watched.map(async record => record.fate === 'timed_out' && (await this.letGoUnsent(id, record))),
    );
    return watched.filter((_, at) => never[at] !== true);
  }

  /**
   * One look, then the news a crash left owed. The debt is paid AFTER the proofs so a send this look finds
   * delivered after all is not reported lost, and in a `finally` so a look that threw does not leave it
   * unpaid. A notice already sent dedupes under its own key.
   *
   * A DEBT STILL OWED SCHEDULES ITS OWN NEXT LOOK. A notifier that was down for a look used to leave the
   * debt on the ledger with nothing coming back to it: no look was scheduled for a final send, and a
   * reader's look is only taken for a send `watching` calls open. So a look that leaves any notice unsent
   * schedules another after twice the wait of the last, up to `OWED_NOTICE_RETRY_LIMIT` in a row; past the
   * limit the debt stays durable and `watching`, and the next reader's look or boot pays it. The wait is
   * the earlier of the debt's and the sends' own next look, since one scheduled look is kept per session.
   */
  private async checkLocked(id: SessionId): Promise<void> {
    this.unpaid.delete(id);
    let seen: readonly SendRecord[] | undefined;
    let lookDelay: number | undefined;
    try {
      seen = await this.ports.ledger.list(id);
      lookDelay = await this.look(id, seen);
    } finally {
      const owed = await this.payOwedNotices(id, seen);
      // A disarm during this look: no retry is scheduled, and none is counted against the debt's limit.
      if (!this.disarmed) {
        const debtDelay = this.debtDelay(id, owed);
        const delay = lookDelay === undefined ? debtDelay : Math.min(lookDelay, debtDelay ?? lookDelay);
        if (delay !== undefined) this.scheduleNext(id, delay);
      }
    }
  }

  /** How long until the next look for an unpaid debt, `undefined` when none is owed or the retries are spent. */
  private debtDelay(id: SessionId, owed: boolean): number | undefined {
    if (!owed) {
      this.debtLooks.delete(id);
      return undefined;
    }
    const looks = this.debtLooks.get(id) ?? 0;
    if (looks >= OWED_NOTICE_RETRY_LIMIT) return undefined;
    this.debtLooks.set(id, looks + 1);
    return this.settings.busyExtensionMs * 2 ** looks;
  }

  /**
   * Pays what the ledger shows owed, and answers whether any notice is STILL owed afterwards. The ledger is read
   * again only when the look's own reading showed a debt, or never got that far; a debt this look wrote itself
   * was already attempted by the settle that wrote it, and is only counted here.
   */
  private async payOwedNotices(id: SessionId, seen: readonly SendRecord[] | undefined): Promise<boolean> {
    if (seen?.some(owesNotices) === false) return this.unpaid.has(id);
    let records: readonly SendRecord[];
    try {
      records = await this.ports.ledger.list(id);
    } catch {
      return true;
    }
    let owed = false;
    for (const record of records) {
      if (!owesNotices(record)) continue;
      const after = await this.tell(id, record, record.noticesOwed ?? []).catch(() => record);
      owed ||= owesNotices(after);
    }
    return owed;
  }

  /** One look at a session's sends. Answers how long until the next one it wants, or `undefined` for none. */
  private async look(id: SessionId, records: readonly SendRecord[]): Promise<number | undefined> {
    const now = Date.parse(this.ports.clock.now());
    // A person's send nothing has been typed for goes FIRST: it is the owner's message, and every other
    // send in this look would otherwise be typed ahead of it into the same queue.
    const watched = (await this.lookedFor(id, records, now)).sort(untypedFirst);
    if (watched.length === 0) return undefined;
    const oldest = Math.min(...watched.map(record => Date.parse(record.acceptedAt)));
    const since = new Date(oldest - this.settings.matchSlackMs).toISOString();
    const reading = await this.ports.evidence.read(id, since).catch(() => UNREADABLE);
    const gated = await gateProofs(this.ports.proofs, { ferret: id, rows: records, inputs: reading.inputs });
    const claimed = evidenceClaims(records);
    for (const key of gated?.claimed ?? []) claimed.add(key);
    // Presence is proof whatever else could not be read: a record that carries the send IS the send
    // arriving. Only absence needs the whole transcript, and `expire` is where absence is decided.
    const verdicts = judgeWatchedSends(watched, claimed, reading.inputs, this.settings.matchSlackMs);
    const freshProofs = new Map<string, SendVerdict>();
    let next: number | undefined;
    const lookAt = async (record: SendRecord): Promise<void> => {
      // A fresh read for an earlier send may have proved this one in the same look.
      if (freshProofs.get(record.sendId)?.delivered !== undefined) return;
      const ordinary = freshProofs.get(record.sendId) ?? verdicts.get(record.sendId);
      const permitted = record.untyped === true ? undefined : gated?.delivered.get(record.sendId);
      const verdict =
        permitted == null
          ? ordinary
          : { ...(ordinary ?? { holding: false, released: false }), delivered: permitted.evidence };
      // Before the proof gate's "not yet": the runner's word is about this very send, and a gate that cannot tell never will.
      const proved = permitted !== null && verdict?.delivered !== undefined;
      if (!proved && isOpenSend(record) && (await this.letGoUnsent(id, record))) {
        await this.settle(id, record, 'timed_out', 'not_delivered');
        return;
      }
      if (permitted === null) {
        const queued =
          ordinary?.queuedAt !== undefined && record.fate === 'accepted'
            ? await this.queued(id, record, ordinary.queuedAt, 'transcript')
            : record;
        const held = await this.holdUnlessAtRest(id, queued, now);
        if (isOpenSend(held))
          next =
            next === undefined
              ? now + this.settings.busyExtensionMs
              : Math.min(next, now + this.settings.busyExtensionMs);
        return;
      }
      if (verdict?.delivered !== undefined) {
        await this.deliver(id, record, verdict, permitted);
        return;
      }
      if (!isOpenSend(record)) {
        // An UNCONFIRMED send may still be sitting typed in the composer: its keys reached a stalled pane
        // after the fill stopped looking (B144). Its Enter is finished here, like an open send's.
        const look = await this.unconfirmedInComposer(id, record, now);
        if (look !== undefined) next = next === undefined ? look : Math.min(next, look);
        return;
      }
      if (record.path === 'channel') {
        const look = await this.channelStep(id, record, verdict, claimed, now);
        if (look !== undefined) next = next === undefined ? look : Math.min(next, look);
        return;
      }
      const proven =
        verdict?.queuedAt !== undefined && record.fate === 'accepted'
          ? await this.queued(id, record, verdict.queuedAt, 'transcript')
          : record;
      const { record: nudged, hold } = await this.nudged(id, proven, await this.paneHold(id, proven), now);
      const current = await this.observed(id, nudged, hold, now);
      const deadline = deadlineOf(current, this.settings);
      const after = now < deadline ? current : await this.expire(id, current, reading, verdict, hold, now, freshProofs);
      if (!isOpenSend(after)) {
        // Settled unconfirmed at the hold ceiling with its text still in the composer: the long watch of
        // `unconfirmedInComposer` takes over, and must be armed now — nothing else would schedule it.
        if (after.fate === 'unaccounted' && after.typedNotSent === true && strandableText(after) !== undefined) {
          const look = now + this.settings.busyExtensionMs;
          next = next === undefined ? look : Math.min(next, look);
        }
        return;
      }
      // A send this look typed is looked at again soon, like any fresh transport. Its FIRST typing keeps the attempt's number.
      const typedNow = after.attempt !== current.attempt || (current.untyped === true && after.untyped !== true);
      const due = deadlineOf(after, this.settings);
      const composerLook = hold === 'composer' ? this.composerLookAt(after, now) : undefined;
      const at = typedNow
        ? now + this.settings.firstCheckMs
        : composerLook === undefined
          ? due
          : Math.min(due, composerLook);
      next = next === undefined ? at : Math.min(next, at);
    };
    for (const record of watched) {
      try {
        await lookAt(record);
      } catch (error) {
        if (!(error instanceof ChangedSendAttempt)) throw error;
        const at = now + this.settings.firstCheckMs;
        if (isOpenSend(error.record)) next = Math.min(next ?? at, at);
      }
    }
    return next === undefined ? undefined : Math.max(0, next - now);
  }

  /**
   * One look at a send handed to the Claude channel: nothing was typed for it, so the only proof is the transcript's.
   *
   *   * The harness's RECEIPT (its `enqueue` line, written the instant the channel message arrives, even mid-turn) makes it
   *     `queued`; from then on it is never typed — it is in Claude's hands, and the user record (idle) or the queued
   *     command (busy) is the delivery, proven like any other send. The MCP server's own claim proves nothing.
   *   * No receipt within `channelReceiptMs` of the claim (or of the send, when the server never claimed it, or the channel
   *     was marked broken meanwhile): nothing is known to have reached Claude, so it falls back to typing, ONCE, by moving
   *     this same row to the typing path (the port also marks the channel broken when a claimed message went unreceived).
   *     A transcript that cannot be read cannot rule a receipt out: nothing is typed on a guess.
   *
   * Answers the instant of its next look, or `undefined` when it settled.
   */
  private async channelStep(
    id: SessionId,
    record: SendRecord,
    verdict: SendVerdict | undefined,
    claimed: ReadonlySet<string>,
    now: number,
  ): Promise<number | undefined> {
    const acceptedAt = Date.parse(record.acceptedAt);
    if (now - acceptedAt >= this.settings.holdLimitMs) {
      await this.settle(id, record, 'unaccounted', 'timeout');
      return undefined;
    }
    if (verdict?.queuedAt !== undefined) return await this.channelReceived(id, record, verdict.queuedAt, now);
    const port = this.ports.channel;
    const claimedAt = port.claimedAt(id, record.sendId);
    const receiptBy = this.receiptBy(acceptedAt, claimedAt);
    // A channel marked broken meanwhile waits for nothing: a send it never claimed goes to the composer now. (One that
    // was accepted before this daemon booted is never "never claimed": its state is unknown, so it waits regardless.)
    if (now < receiptBy && !(claimedAt === undefined && port.broken(id) && acceptedAt >= port.bootedAt))
      return receiptBy;
    // ONE MORE LOOK before the only typing: a receipt that was merely slow must never become a second copy.
    const fresh = await this.ports.evidence
      .read(id, new Date(acceptedAt - this.settings.matchSlackMs).toISOString())
      .catch(() => UNREADABLE);
    const gate =
      this.ports.proofs === undefined
        ? undefined
        : await gateProofs(this.ports.proofs, {
            ferret: id,
            rows: await this.ports.ledger.list(id),
            inputs: fresh.inputs,
          });
    const taken = new Set(claimed);
    for (const key of gate?.claimed ?? []) taken.add(key);
    const ordinary = judgeWatchedSends([record], taken, fresh.inputs, this.settings.matchSlackMs).get(record.sendId);
    const permitted = record.untyped === true ? undefined : gate?.delivered.get(record.sendId);
    if (permitted === null) {
      const held = await this.holdOff(id, record, now);
      return isOpenSend(held) ? now + this.settings.busyExtensionMs : undefined;
    }
    const again =
      permitted == null
        ? ordinary
        : {
            ...(ordinary ?? { holding: false, released: false }),
            delivered: permitted.evidence,
          };
    if (again?.delivered !== undefined) {
      await this.deliver(id, record, again, permitted);
      return undefined;
    }
    if (again?.queuedAt !== undefined) return await this.channelReceived(id, record, again.queuedAt, now);
    // A claim granted while that transcript was being read has its own, later deadline: the server may still write it.
    const lateClaim = port.claimedAt(id, record.sendId);
    if (claimedAt === undefined && lateClaim !== undefined) return this.receiptBy(acceptedAt, lateClaim);
    if (!fresh.readable) {
      if (now < acceptedAt + this.settings.channelUnreadableMs) return now + this.settings.firstCheckMs;
      await this.settle(
        id,
        record,
        'unaccounted',
        fresh.unbound === true ? 'transcript_unbound' : 'transcript_unreadable',
      );
      return undefined;
    }
    // A send the server CLAIMED (or one accepted before this boot, whose claim is unknown) may already have reached the harness
    // in ANOTHER conversation (`/clear`), where the receipt look above never reads: typing it now would be the second copy.
    // Said as "may still have landed". One nobody claimed was never handed over: typing it once is right.
    if ((claimedAt !== undefined || acceptedAt < port.bootedAt) && (await this.movedOn(id, record))) {
      await this.settle(id, record, 'unaccounted', 'transcript_unreadable');
      return undefined;
    }
    try {
      await port.fallBackToTyping(id, record);
    } catch (error) {
      // The row is still a channel row, so the next look tries again; ids only, never the message.
      this.ports.warn?.('a channel send could not be moved to the typing path and will be tried again', {
        ferret: id,
        sendId: record.sendId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return now + this.settings.untypedLookMs;
  }

  /**
   * The instant before which a channel send is not given up on. Claimed: the grant, plus the time the server may still
   * take to write it (its answer can arrive late, and it then writes only within that budget of ITS send, which is never
   * after the grant), plus the receipt window. Never claimed: the window from the send; but a send accepted before this
   * daemon booted has an unknown claim state, so it waits the budget and the window from boot.
   */
  private receiptBy(acceptedAt: number, claimedAt: number | undefined): number {
    const port = this.ports.channel;
    const window = this.settings.channelReceiptMs;
    if (claimedAt !== undefined) return claimedAt + port.writeBudgetMs + window;
    if (acceptedAt < port.bootedAt) return port.bootedAt + port.writeBudgetMs + window;
    return acceptedAt + window;
  }

  /** The transcript's enqueue line proves Claude received a channel send: it is `queued` and never typed. */
  private async channelReceived(id: SessionId, record: SendRecord, queuedAt: string, now: number): Promise<number> {
    this.ports.channel.received(id, record.sendId);
    if (record.fate === 'accepted') await this.queued(id, record, queuedAt, 'transcript');
    return now + this.settings.busyExtensionMs;
  }

  private async deliver(
    id: SessionId,
    record: SendRecord,
    verdict: SendVerdict,
    permitted?: PermittedEvidence,
  ): Promise<void> {
    if (record.path === 'channel') this.ports.channel.received(id, record.sendId);
    this.restingSince.delete(record.sendId);
    // Its senders may have been told it could not be confirmed. The correction is written WITH the fate, as the failure's
    // own debt is, and the notifier says it only to a sender that really was told.
    const corrected = maybeToldOtherwise(record) ? failureAudience(record) : [];
    const delivered = await this.patch(id, record, {
      fate: 'delivered',
      fateAt: this.ports.clock.now(),
      evidence: verdict.delivered,
      ...(permitted?.aliases === undefined && record.evidenceAliases === undefined
        ? {}
        : {
            evidenceAliases: [
              ...new Set([
                ...(record.evidenceAliases ?? []),
                ...(record.evidence === undefined ? [] : [record.evidence.key]),
                ...(permitted?.aliases ?? []),
              ]),
            ],
          }),
      deadlineAt: undefined,
      unaccountedReason: undefined,
      retryable: undefined,
      cancelEffect: undefined,
      // Delivered after all: the "it did not arrive" news a crash left owed would now be false, so it is replaced.
      noticesOwed: corrected.length > 0 ? corrected : undefined,
    });
    await this.ports.repository.journal(id, 'control.send_delivered', {
      sendId: record.sendId,
      attempt: record.attempt ?? 1,
      // A repair says what it corrected, so the history shows the earlier fate was a reading failure.
      ...(isOpenSend(record) ? {} : { corrected: record.fate }),
    });
    if (delivered !== undefined && corrected.length > 0) await this.tell(id, delivered, corrected);
  }

  private async queued(
    id: SessionId,
    record: SendRecord,
    queuedAt: string,
    proof: 'transcript' | 'pane',
  ): Promise<SendRecord> {
    const next = await this.patch(id, record, {
      fate: 'queued',
      fateAt: this.ports.clock.now(),
      queuedAt,
      queueProof: proof,
      typedNotSent: undefined,
    });
    await this.ports.repository.journal(id, 'control.send_queued', { sendId: record.sendId, proof });
    return next ?? record;
  }

  /**
   * A message the RUNNER held behind a turn, whose agent then ended: the runner knows it never sent it, so it is not "may have
   * arrived". Asked at every look, before a pane is read: the ferret may be back, and the words must not be typed by themselves.
   */
  private async letGoUnsent(id: SessionId, record: SendRecord): Promise<boolean> {
    // Whatever the row says of it: a runner that takes a message at once leaves it `accepted`, not `queued`. One nothing was typed for is
    // the queue's own to type.
    if (record.untyped === true) return false;
    const asked = this.ports.terminal.neverSent?.(id, record.sendId);
    return (await asked?.catch(() => false)) === true;
  }

  /** Where the pane holds this send right now. A held-for-revive record has no pane to look in. */
  private async paneHold(id: SessionId, record: SendRecord): Promise<PaneHold> {
    const text = record.matchText ?? record.message;
    return await this.ports.terminal.heldAt(id, text, record.sendId).then(
      where => where ?? 'nowhere',
      () => 'unreadable' as const,
    );
  }

  /**
   * Moves what the pane shows onto the record, on EVERY look rather than only at a deadline.
   *
   * A message left TYPED in the composer is said as itself once it has sat there `typedStableMs` — a harness never submits
   * composer text on its own, so "Sending" would be a promise nothing is keeping. One that shows up in
   * the harness's own queue becomes `queued` on that proof, and a typed flag the pane no longer
   * supports is dropped.
   */
  private async observed(id: SessionId, record: SendRecord, hold: PaneHold, now: number): Promise<SendRecord> {
    if (hold === 'queue' && record.fate === 'accepted')
      return await this.queued(id, record, this.ports.clock.now(), 'pane');
    // Text still in the composer is only SAID to be unsent once it has sat there for `typedStableMs`: a
    // harness needs a moment between Enter and its transcript record, and a flag raised in that window
    // flips to "delivered" a second later. Once raised it stays for as long as the pane shows the text.
    const typed =
      hold === 'composer' &&
      (record.typedNotSent === true || now - this.typedSince(record) >= this.typedAfterMs(record));
    if (hold === 'unreadable' || typed === (record.typedNotSent === true)) return record;
    const next = await this.patch(id, record, { typedNotSent: typed ? true : undefined });
    if (typed) await this.ports.repository.journal(id, 'control.send_typed_not_sent', { sendId: record.sendId });
    return next ?? record;
  }

  /** When the current attempt put this send in the composer, in epoch milliseconds. */
  private typedSince(record: SendRecord): number {
    return Date.parse(record.attemptAt ?? record.acceptedAt);
  }

  /**
   * Presses Enter again for a POINTER of ours left typed in the composer, when its next nudge is due.
   *
   * A swallowed Enter used to end the daemon's part: the pointer sat in the composer, the row read
   * "typed, not sent", and every later send was refused over a draft the person never wrote. Only a
   * pointer is nudged — its text is the daemon's own, so it can never be a person's draft — and only
   * `submitNudgesMs.length` times an attempt. The pane is read again afterwards, since a nudge that
   * took leaves nothing in the composer to report.
   */
  private async nudged(
    id: SessionId,
    record: SendRecord,
    hold: PaneHold,
    now: number,
  ): Promise<{ readonly record: SendRecord; readonly hold: PaneHold }> {
    const due = this.nudgeDue(record);
    if (hold !== 'composer' || due === undefined || now < due) return { record, hold };
    const after = await this.ports.attempts.resubmit(id, record.sendId).catch(() => undefined);
    if (after === undefined) return { record, hold };
    return { record: after, hold: await this.paneHold(id, after) };
  }

  /** When this send's next Enter nudge is due, or `undefined` when it cannot be stranded or has none left. */
  private nudgeDue(record: SendRecord): number | undefined {
    if (strandableText(record) === undefined) return undefined;
    const offset = this.settings.submitNudgesMs[record.submitNudges ?? 0];
    return offset === undefined ? undefined : this.typedSince(record) + offset;
  }

  /** How long text must sit in the composer before it is said to be typed and not sent. */
  private typedAfterMs(record: SendRecord): number {
    if (strandablePointer(record) === undefined) return this.settings.typedStableMs;
    return (this.settings.submitNudgesMs.at(-1) ?? 0) + this.settings.typedStableMs;
  }

  /**
   * The next look a send still in the composer needs: its next nudge, or the moment it becomes typed
   * and not sent. A nudge already due — one the pane deferred, mid-turn or behind a dialog — is looked
   * at again no sooner than a first check would be, so a pane that stays busy is not polled hot.
   */
  private composerLookAt(record: SendRecord, now: number): number | undefined {
    const typed = record.typedNotSent === true ? undefined : this.typedSince(record) + this.typedAfterMs(record);
    const pressed = this.pressLookAt(record, now);
    if (typed === undefined) return pressed;
    return pressed === undefined ? typed : Math.min(typed, pressed);
  }

  /**
   * B144 — THE SEND THE FILL GAVE UP ON. A typing the pane did not draw in time is settled `unaccounted`
   * (`landing_unconfirmed`) at once, and the tracker used to look at such a send only for a transcript record
   * proving it delivered. But a stalled pane draws the keys LATER: on 2026-11-02 a ferret's turn pointer
   * appeared in its composer after the fill had stopped looking, nothing ever pressed Enter on it, and the
   * ferret sat idle for five hours with it typed there. So the send's composer is looked at, and its own text
   * found there exactly gets a verified, counted Enter (`resubmit`, which re-opens it once the text leaves).
   *
   * B187 — NO BLIND SPOT, AND ONE ENTER THEN A RAISE. The look used to end `strandedWatchMs` after the typing: a
   * message nelly's pane drew later than that sat in its box for two days, because nothing looked again. Now the
   * fast cadence ends there and a back-off takes over (the wait doubles from `busyExtensionMs` to
   * `strandedBackoffMaxMs`) for as long as the send is watched at all. A send seen in the box that late has
   * every one of its scheduled Enters overdue, so it gets exactly ONE verified Enter instead; if its text is
   * still there `typedStableMs` later the Enter did not take, and the send is RAISED: it keeps `typedNotSent`,
   * reads `typed_not_submitted`, and the journal says `control.send_stranded` — the Warden's input-stuck reads it
   * from there, and the app row and the sender say it in words.
   *
   * Answers when to look again, or `undefined` when there is nothing left to wait for here.
   */
  private async unconfirmedInComposer(id: SessionId, record: SendRecord, now: number): Promise<number | undefined> {
    if (record.fate !== 'unaccounted' || record.held === true || strandableText(record) === undefined) return undefined;
    const seen = record.typedNotSent === true;
    const age = now - this.typedSince(record);
    // Seen in the composer, it is watched as long as a repair is; never seen, as long as `watches` keeps it.
    if (seen && age > this.settings.repairLimitMs) return undefined;
    const hold = await this.paneHold(id, record);
    if (hold === 'unreadable') return now + this.settings.busyExtensionMs;
    if (hold !== 'composer') {
      // Gone from the composer: the flag the app and the Warden read is dropped, so neither calls it stuck.
      if (seen) await this.patch(id, record, { typedNotSent: undefined });
      this.pressedAt.delete(record.sendId);
      return seen ? undefined : now + this.unseenLookDelay(record, now);
    }
    // There: said so on the record, so the Warden reads a fresh fact rather than a guess from the turn clock.
    let current = record;
    if (!seen) {
      current = (await this.patch(id, record, { typedNotSent: true })) ?? record;
      await this.ports.repository.journal(id, 'control.send_typed_not_sent', { sendId: record.sendId });
    }
    // Seen past its whole Enter schedule, it has one Enter, not the overdue three.
    const late = age >= this.lateAfterMs();
    const due = this.nudgeDue(current);
    if (due !== undefined && now >= due && (!late || (current.submitNudges ?? 0) < 1)) {
      const after = (await this.ports.attempts.resubmit(id, record.sendId).catch(() => undefined)) ?? current;
      // Entered: it is an open send again, and `resubmit` asked for the look that follows it.
      if (isOpenSend(after)) return undefined;
      current = after;
      this.pressedAt.set(record.sendId, now);
    }
    if (!late) return this.pressLookAt(current, now) ?? now + this.settings.busyExtensionMs;
    return await this.raisedOrWatched(id, current, now);
  }

  /**
   * A late send's text is still in the box. Once its one Enter has had `typedStableMs` to take (a daemon that
   * restarted since has no press time, and its Enter is long past) it is raised; before that, the look is
   * set for when the wait ends. A send already raised is looked at slowly so the flag stays true to the screen.
   */
  private async raisedOrWatched(id: SessionId, record: SendRecord, now: number): Promise<number> {
    if ((record.submitNudges ?? 0) < 1 || record.unaccountedReason === 'typed_not_submitted')
      return now + this.settings.busyExtensionMs;
    const pressed = this.pressedAt.get(record.sendId);
    if (pressed !== undefined && now - pressed < this.settings.typedStableMs)
      return pressed + this.settings.typedStableMs;
    await this.patch(id, record, { unaccountedReason: 'typed_not_submitted' });
    await this.ports.repository.journal(id, 'control.send_stranded', { sendId: record.sendId });
    return now + this.settings.busyExtensionMs;
  }

  /** How long after its typing a send counts as late when first seen in the composer: past its whole Enter schedule. */
  private lateAfterMs(): number {
    return (this.settings.submitNudgesMs.at(-1) ?? 0) + this.settings.typedStableMs;
  }

  /**
   * How long until the next look at an unconfirmed send never yet seen in the composer: twice within seconds of its
   * settling (`unseenLooksMs`), then by its age: the fast cadence while its keys may still be arriving, then a wait that doubles from that cadence to the back-off
   * ceiling (each look waits as long as the send has been past the fast window).
   */
  private unseenLookDelay(record: SendRecord, now: number): number {
    const settled = Date.parse(record.fateAt ?? record.attemptAt ?? record.acceptedAt);
    const soon = this.settings.unseenLooksMs.find(offset => settled + offset > now);
    // A clock set back puts the settling ahead of now; the wait is never longer than it was without these looks.
    if (soon !== undefined) return Math.min(settled + soon - now, this.settings.busyExtensionMs);
    const past = now - this.typedSince(record) - this.settings.strandedWatchMs;
    if (past <= 0) return this.settings.busyExtensionMs;
    return Math.min(this.settings.strandedBackoffMaxMs, Math.max(this.settings.busyExtensionMs, past));
  }

  /**
   * The next look a send's Enter nudge needs: when it falls due, or — for one already due that the pane
   * deferred, mid-turn or behind a dialog — after `deferredNudgeMs`, so a pane that stays busy for a long
   * turn is not polled hot. `undefined` when it has no nudge left.
   */
  private pressLookAt(record: SendRecord, now: number): number | undefined {
    const nudge = this.nudgeDue(record);
    if (nudge === undefined) return undefined;
    return nudge > now ? Math.max(nudge, now + this.settings.firstCheckMs) : now + this.settings.deferredNudgeMs;
  }

  /** Whether the harness may have gone on in another conversation since this send (a doubt, or a look that fails, counts). */
  private async movedOn(id: SessionId, record: SendRecord): Promise<boolean> {
    const ask = this.ports.evidence.movedOn;
    if (ask === undefined) return false;
    return await ask.call(this.ports.evidence, id, record.acceptedAt).then(
      moved => moved,
      () => true,
    );
  }

  /**
   * A send's deadline passed without proof. Decides, from everything readable, whether it is still
   * held somewhere, proven absent (re-attempt, or `timed_out` after the last attempt), or unprovable.
   */
  private async expire(
    id: SessionId,
    record: SendRecord,
    reading: SendEvidenceReading,
    verdict: SendVerdict | undefined,
    hold: PaneHold,
    now: number,
    freshProofs: Map<string, SendVerdict>,
  ): Promise<SendRecord> {
    if (record.untyped === true)
      return leftTooLong(record, now)
        ? await this.settle(id, record, 'timed_out', 'not_delivered')
        : await this.typeUntyped(id, record, now);
    // Still reading a long transcript is waiting, not unreadable: the lead's 369 MB transcript was called
    // unreadable on every look, each send to it settled "unconfirmed" and its sender was told it may need
    // sending again — though every one had arrived. The hold ceiling still ends a read that never finishes.
    const readable = readableSince(reading, this.lookedForSince(record));
    if (!readable && reading.catchingUp === true) return await this.holdOff(id, record, now);
    if (!readable) {
      // A harness parked on a dialog writes no transcript at all, so "unreadable" was true and useless:
      // the screen says what is wrong, and the person can fix it. A transcript that was never PROVEN
      // is said as itself, because its remedy is a restart and a re-send would only add a copy.
      const blocked = await this.ports.terminal.observe(id).catch(() => undefined);
      // A read that cannot prove absence can still show the harness HOLDING the message, and so can the screen: that is
      // waiting, not doubt. Asked before anything is said, or a busy ferret's sender hears "could not confirm" in seconds.
      if (blocked?.blockingPrompt === undefined && reading.unbound !== true)
        if (await this.heldByLiveHarness(id, record, verdict, hold, blocked))
          return await this.holdUnlessAtRest(id, record, now);
      const reason: SendUnaccountedReason =
        blocked?.blockingPrompt !== undefined
          ? 'blocked_by_prompt'
          : reading.unbound === true
            ? 'transcript_unbound'
            : 'transcript_unreadable';
      return await this.settle(id, record, 'unaccounted', reason);
    }
    if (record.path === 'revive') return await this.unprovenRevive(id, record, verdict, hold, now);
    const target = await this.ports.repository.read(id);
    if (target === undefined || TERMINAL_SEND_STATUSES.has(target.status)) return await this.ended(id, record);
    const pane = await this.ports.terminal.observe(id).catch(() => undefined);
    if (pane === undefined) return await this.settle(id, record, 'unaccounted', 'pane_unreadable');
    if (!pane.alive || pane.dead) return await this.ended(id, record);
    // Not delivered, and nothing will be until somebody answers the dialog: retyping would type into it.
    if (pane.blockingPrompt !== undefined) return await this.settle(id, record, 'unaccounted', 'blocked_by_prompt');
    // A send typed into a mid-turn pane is in the harness's queue, and the queue is where a frame can
    // fail to show it: a long message pushes its own head off the top of a short pane. That is a reason
    // to WAIT, not to report — the turn's end either submits what the queue held (the transcript then
    // proves it delivered) or leaves it provably empty. Only a pane no turn is running in has nothing
    // left to wait for, and an unreadable one is then said as unconfirmed.
    const waitsForTurnEnd = paneMidTurn(target, pane) && typedIntoBusyPane(record);
    if (hold === 'unreadable' && !waitsForTurnEnd)
      return await this.settle(id, record, 'unaccounted', 'pane_unreadable');
    // Still held — behind a busy turn, or sitting in the composer. That is waiting, not loss.
    if (verdict?.holding === true || hold !== 'nowhere') return await this.holdUnlessAtRest(id, record, now);
    // A mid-turn pane can hold a copy where no reading reaches: a queue rendering this daemon does not
    // recognise is exactly that, and calling it lost is how one message became four copies. So a send
    // already typed into a mid-turn pane is proven absent only once the turn ends — when the harness
    // has either submitted what it held, and the transcript says so, or holds nothing at all.
    if (waitsForTurnEnd) return await this.holdUnlessAtRest(id, record, now);
    // The agent took a turn AFTER this send went in. Whatever the transcript matcher could not read, a
    // message that was typed or queued and then followed by a turn was what that turn worked on: typing
    // it again is the duplicate in the receiver's chat. Waiting is safe — the transcript can still prove
    // it, and the hold ceiling still ends it as unconfirmed rather than as lost.
    if (turnStartedAfter(record, target)) return await this.holdUnlessAtRest(id, record, now);
    // Not in the transcript, not in the harness's queue, not on screen, and none of it held anywhere: only now may absence be said.
    // The harness may have gone on in another conversation (`/clear`), whose file this evidence never reads, and then "not in the
    // file" proves nothing: the message is NEVER typed again by itself, and never called failed. It is said as "may still have
    // landed", with the person's send-again button (the same words as a transcript that could not be read).
    if (await this.movedOn(id, record)) return await this.settle(id, record, 'unaccounted', 'transcript_unreadable');
    // A command of the harness mostly leaves no record at all, so it is never proven absent, and never typed a second time. One that
    // may still be running is waited for: a long `/compact` is recorded only when it is done. Any other screen (a command's own
    // panel) is not work, and waiting for it would hold the queue.
    if (isHarnessCommand(record.message))
      return pane.activeWork || pane.compacting === true
        ? await this.holdOff(id, record, now)
        : await this.settle(id, record, 'unaccounted', 'landing_unconfirmed');
    // PROVEN ABSENT: not in the transcript, not in the harness's queue, not on screen.
    const reason: SendUnaccountedReason = verdict?.released === true ? 'composer_discarded' : 'not_delivered';
    if (!leftTooLong(record, now) && (record.attempt ?? 1) < attemptsAllowed(record, this.settings)) {
      // The earlier transcript read may have become stale while the pane was read. Re-prove now;
      // the remaining read-to-key interval is guarded by the service's fresh pane/ledger checks.
      const latest = await this.ports.ledger.list(id);
      const current = latest.find(row => row.sendId === record.sendId);
      if (current === undefined) throw new Error('the send disappeared before its resend');
      if (!isOpenSend(current) || current.attempt !== record.attempt || current.attemptAt !== record.attemptAt)
        return current;
      const watching = await this.lookedFor(id, latest, now);
      const since = new Date(
        Math.min(...watching.map(row => Date.parse(row.acceptedAt))) - this.settings.matchSlackMs,
      ).toISOString();
      const slowly = this.settings.slowReadLimitMs;
      if (this.freshReads.has(id)) return await this.holdUnlessAtRest(id, current, now, slowly);
      const pending = this.ports.evidence.read(id, since).catch(() => UNREADABLE);
      this.freshReads.set(id, pending);
      void pending.then(() => this.freshReads.delete(id));
      let cancel = (): void => {};
      const timeout = new Promise<SendEvidenceReading>(resolve => {
        cancel = this.ports.after(milliseconds(5_000), () => resolve(UNREADABLE));
      });
      const fresh = await Promise.race([pending, timeout]).finally(() => cancel());
      const read = readableSince(fresh, this.lookedForSince(current));
      const limit = read ? this.settings.restLimitMs : slowly;
      const gate = await gateProofs(this.ports.proofs, { ferret: id, rows: latest, inputs: fresh.inputs });
      if (gate?.delivered.get(current.sendId) === null) return await this.holdUnlessAtRest(id, current, now, limit);
      const claimed = evidenceClaims(latest);
      for (const key of gate?.claimed ?? []) claimed.add(key);
      const verdicts = new Map(judgeWatchedSends(watching, claimed, fresh.inputs, this.settings.matchSlackMs));
      for (const row of watching) {
        const permitted = row.untyped === true ? undefined : gate?.delivered.get(row.sendId);
        if (permitted === null) continue;
        const ordinary = verdicts.get(row.sendId);
        const proof =
          permitted == null
            ? ordinary
            : { ...(ordinary ?? { holding: false, released: false }), delivered: permitted.evidence };
        if (proof !== undefined) verdicts.set(row.sendId, proof);
        if (proof?.delivered !== undefined || proof?.holding === true) freshProofs.set(row.sendId, proof);
        // Another row's changed attempt ends only that row's work, never this row's own hold-off below.
        if (proof?.delivered !== undefined)
          await this.deliver(id, row, proof, permitted).catch((error: unknown) => {
            if (!(error instanceof ChangedSendAttempt) || row.sendId === record.sendId) throw error;
          });
      }
      const again = verdicts.get(record.sendId);
      if (again?.delivered !== undefined) {
        return { ...current, fate: 'delivered', evidence: again.delivered };
      }
      if (!read || again?.holding === true) return await this.holdUnlessAtRest(id, current, now, limit);
      // A claimed receipt cannot prove delivery twice, but its words still rule out absence.
      const alone = judgeWatchedSends([current], new Set(), fresh.inputs, this.settings.matchSlackMs).get(
        record.sendId,
      );
      const words = (text: string): string => text.normalize('NFC').replace(/\s+/gu, '');
      const needle = words(current.matchText ?? current.message);
      const found = fresh.inputs.some(
        input =>
          Date.parse(input.observedAt) >= Date.parse(current.acceptedAt) - this.settings.matchSlackMs &&
          words(input.text).includes(needle),
      );
      if (alone?.delivered !== undefined || found) return await this.holdUnlessAtRest(id, current, now);
      const typedFrom = Date.parse(this.ports.clock.now());
      const retried = await this.ports.attempts.reattempt(id, record.sendId, current).then(
        (next): SendRecord | SendRetypeWithheld | undefined => next,
        (error: unknown) =>
          error instanceof SendDraftRefused
            ? new SendRetypeWithheld('the composer holds a draft; no key was sent', 'held')
            : error instanceof SendRetypeWithheld
              ? error
              : undefined,
      );
      // The absence proof preceded this typing: an unknown failure may have sent keys, so it
      // cannot prove the new attempt absent or offer the sender an unqualified Retry.
      if (retried === undefined) return await this.afterUnknownRetype(id, record, typedFrom);
      // The pane, re-read under the send lock, said not to type: held or mid-turn is waiting, and a
      // pane that could not rule a held copy out is unconfirmed — never "not delivered".
      if (retried instanceof SendRetypeWithheld)
        return retried.reason === 'unreadable'
          ? await this.settle(id, record, 'unaccounted', 'pane_unreadable')
          : await this.holdOff(id, record, now);
      // A retry that found the send held proved it `queued` instead of typing it, and waits like one.
      return retried.attempt === record.attempt && retried.attemptAt === record.attemptAt
        ? await this.holdOff(id, retried, now)
        : retried;
    }
    return await this.settle(id, record, 'timed_out', reason);
  }

  /** The instant a send is looked for since: its acceptance, less the slack between the two clocks. */
  private lookedForSince(record: SendRecord): number {
    return Date.parse(record.acceptedAt) - this.settings.matchSlackMs;
  }

  /** Whether a harness that still runs holds this send: its own queue record, the screen, or a turn it was typed behind. */
  private async heldByLiveHarness(
    id: SessionId,
    record: SendRecord,
    verdict: SendVerdict | undefined,
    hold: PaneHold,
    pane: SendPaneObservation | undefined,
  ): Promise<boolean> {
    if (pane === undefined || !pane.alive || pane.dead) return false;
    const target = await this.ports.repository.read(id);
    if (target === undefined || TERMINAL_SEND_STATUSES.has(target.status)) return false;
    return (
      verdict?.holding === true ||
      hold === 'queue' ||
      hold === 'composer' ||
      (paneMidTurn(target, pane) && typedIntoBusyPane(record))
    );
  }

  /**
   * An unknown failure of this lease's own resend: the stored row, not our snapshot, says what happened.
   *
   * The service stores its attempt BEFORE the keys and a landing it could not confirm AFTER them, so the
   * row may already be attempt N+1 and final, with the error thrown past us. Settling with the old
   * attempt would be refused and swallowed, and a final row is looked at by nobody: its sender would
   * never be told. So: this lease's own N+1 that is final still owes its audience (told once, no second
   * journal line); that one still open is settled unconfirmed with its notice; the old attempt is settled
   * as before; anything else (a person's Retry, a vanished row) is left alone. Never typed again.
   */
  private async afterUnknownRetype(id: SessionId, record: SendRecord, typedFrom: number): Promise<SendRecord> {
    const row = await this.ports.ledger
      .list(id)
      .then(rows => rows.find(entry => entry.sendId === record.sendId))
      .catch(() => undefined);
    if (row === undefined) return record;
    const attempt = record.attempt ?? 1;
    if ((row.attempt ?? 1) === attempt && row.attemptAt === record.attemptAt)
      return await this.settle(id, record, 'unaccounted', 'landing_unconfirmed');
    const ours = (row.attempt ?? 1) === attempt + 1 && Date.parse(row.attemptAt ?? row.acceptedAt) >= typedFrom;
    if (!ours) return row;
    if (isOpenSend(row)) return await this.settle(id, row, 'unaccounted', 'landing_unconfirmed');
    // Cancelled or proven delivered meanwhile: there is no bad news to tell.
    if (row.fate !== 'unaccounted') return row;
    const audience = row.senderKind === 'agent' ? failureAudience(row) : [];
    if (audience.length === 0 || (row.noticesOwed ?? []).length > 0) return row;
    const owed = (await this.patch(id, row, { noticesOwed: audience })) ?? row;
    return await this.tell(id, owed, audience);
  }

  /**
   * A revive-carried send past its deadline with no proof: UNCONFIRMED, NEVER "NOT DELIVERED".
   *
   * Its message was written to the turn file the relaunch started on, and the pointer typed at that
   * file is all a transcript can show. So a missing pointer is missing PROOF — the agent may have read
   * the file, worked, and even finished before this look — and a sender told "it did not reach it"
   * sends the copy that lands twice. Nor is it ever typed again: the relaunch is not the tracker's to
   * repeat. A pointer still visibly held on screen is waiting; anything else is said as unconfirmed,
   * and stays watched, so a pointer that turns up later still proves it delivered.
   */
  private async unprovenRevive(
    id: SessionId,
    record: SendRecord,
    verdict: SendVerdict | undefined,
    hold: PaneHold,
    now: number,
  ): Promise<SendRecord> {
    if (verdict?.holding === true || hold === 'composer' || hold === 'queue')
      return await this.holdOff(id, record, now);
    const pane = await this.ports.terminal.observe(id).catch(() => undefined);
    const reason: SendUnaccountedReason =
      pane?.blockingPrompt !== undefined ? 'blocked_by_prompt' : 'revive_unconfirmed';
    return await this.settle(id, record, 'unaccounted', reason);
  }

  /**
   * Types a person's send that nothing was typed for, now that its look is due.
   *
   * None of the absence proofs below apply: no key was ever sent, so no copy can be in the composer, the
   * harness's queue or the transcript, and a turn the agent took since cannot have been about it. The
   * re-attempt still reads the pane under the send lock and refuses to type into a composer it cannot
   * prove empty — that refusal, or a draft in the way, is a reason to look again soon, not a loss.
   */
  private async typeUntyped(id: SessionId, record: SendRecord, now: number): Promise<SendRecord> {
    const target = await this.ports.repository.read(id);
    if (target === undefined || TERMINAL_SEND_STATUSES.has(target.status))
      return await this.settle(id, record, 'timed_out', 'ferret_ended');
    const typed = await this.ports.attempts.reattempt(id, record.sendId, record).catch(async () => {
      const current = (await this.ports.ledger.list(id)).find(row => row.sendId === record.sendId);
      if (current === undefined) throw new Error('the send disappeared during its first typing');
      // The service clears untyped BEFORE its first key. Its stored row, not our stale snapshot,
      // decides whether a lost answer may still mean the owner's words reached the pane.
      return current.untyped !== true && isOpenSend(current) ? await this.holdOff(id, current, now) : current;
    });
    if (!isOpenSend(typed)) return typed;
    if (typed.untyped !== true) return await this.unstuck(id, typed, now);
    return await this.holdOff(id, await this.raiseStuck(id, typed, now), now);
  }

  /**
   * SAYS A SEND IS STUCK, ONCE, instead of retrying it in silence.
   *
   * An idle harness draws nothing by itself, so a screen the composer reader refused is the SAME screen at every try:
   * every five seconds, a capture, a refusal, nothing typed, and nobody told. In v4 that was 2,773 tries over six and a
   * half hours for one ferret's message, and ten minutes for the owner's own, each ended only by the owner touching the
   * pane. Past `stuckAlarmMs` the row is marked `stuckAt` (the app says "not delivered yet" and what to do), the
   * journal says `control.send_stuck`, and the alarm is raised. The tries go on: a redraw lets the message through.
   */
  private async raiseStuck(id: SessionId, record: SendRecord, now: number): Promise<SendRecord> {
    const waited = now - Date.parse(record.acceptedAt);
    if (record.stuckAt !== undefined || waited < this.settings.stuckAlarmMs) return record;
    const marked = (await this.patch(id, record, { stuckAt: new Date(now).toISOString() })) ?? record;
    await this.ports.repository.journal(id, 'control.send_stuck', {
      sendId: record.sendId,
      outcome: 'untyped',
      waitedMs: waited,
    });
    // A failing alarm never fails the look: the mark and the journal already say it.
    await this.ports.alarm.stuck(id, marked, waited).catch(() => undefined);
    return marked;
  }

  /** A stuck send that a try finally typed: the mark comes off, and the journal says how long it waited. */
  private async unstuck(id: SessionId, record: SendRecord, now: number): Promise<SendRecord> {
    if (record.stuckAt === undefined) return record;
    const cleared = (await this.patch(id, record, { stuckAt: undefined })) ?? record;
    await this.ports.repository.journal(id, 'control.send_unstuck', {
      sendId: record.sendId,
      outcome: 'typed',
      waitedMs: now - Date.parse(record.acceptedAt),
    });
    return cleared;
  }

  /**
   * A TYPED send whose session ended before anything proved it: UNCONFIRMED, never "not delivered".
   *
   * The session ending says nothing about the message — a harness queue holding it at a restart, or a
   * turn that read it as the pane died, delivers it all the same — and "not delivered" told the owner a
   * message the lead had read never arrived. It stays watched, so a transcript record found later proves
   * it delivered after all. Only a send nothing was ever typed for (`untyped`) is proven absent.
   */
  private async ended(id: SessionId, record: SendRecord): Promise<SendRecord> {
    return await this.settle(id, record, record.untyped === true ? 'timed_out' : 'unaccounted', 'ferret_ended');
  }

  /**
   * NOTHING WAITS BEHIND A SEND THAT NOBODY CAN PROVE. A typed send that can be called neither delivered nor absent is waited
   * for, and that is right while the harness works. At a pane AT REST there is nothing left to wait for: a `/compact` typed in
   * the moment a turn ended stayed open for minutes, its own words in the transcript ruling out absence and proving nothing,
   * and every message behind it stood still at an idle ferret. Past `restLimitMs` it is said unconfirmed instead: it is never
   * typed again, a late proof still makes it delivered, and the queue goes on.
   *
   * TWO LOOKS IN A ROW, `firstCheckMs` apart: a turn that ends between a look's read of the transcript and its read of the
   * pane looks at rest with its proof just written, and the second look reads that proof.
   *
   * `limitMs` is longer where the last read before a retype failed or was too slow (`slowReadLimitMs`): the message may have been
   * swallowed, and a busy computer must not turn "typed again a minute later" into "given up after two seconds".
   */
  private async holdUnlessAtRest(
    id: SessionId,
    record: SendRecord,
    now: number,
    limitMs: number = this.settings.restLimitMs,
  ): Promise<SendRecord> {
    const reason = await this.unprovenAtRest(id, record, now, limitMs);
    if (reason === undefined) {
      this.restingSince.delete(record.sendId);
      return await this.holdOff(id, record, now);
    }
    const { attempt, attemptAt } = record;
    const seen = this.restingSince.get(record.sendId);
    const since = seen !== undefined && seen.attempt === attempt && seen.attemptAt === attemptAt ? seen.since : now;
    const settledAt = since + this.settings.firstCheckMs;
    if (now < settledAt) {
      this.restingSince.set(record.sendId, { attempt, attemptAt, since });
      return (await this.patch(id, record, { deadlineAt: new Date(settledAt).toISOString() })) ?? record;
    }
    return await this.settle(id, record, 'unaccounted', reason);
  }

  /** Why an open send is given up as unconfirmed at a pane at rest, or `undefined` while there is something to wait for. */
  private async unprovenAtRest(
    id: SessionId,
    record: SendRecord,
    now: number,
    limitMs: number,
  ): Promise<SendUnaccountedReason | undefined> {
    // A send the harness is proven to hold blocks nobody, and one nothing was typed for is the queue's own to type.
    if (record.fate !== 'accepted' || record.untyped === true) return undefined;
    // Past the hold ceiling `holdOff` ends it, in its own words.
    if (now - Date.parse(record.acceptedAt) >= this.settings.holdLimitMs) return undefined;
    if (now - this.typedSince(record) < limitMs) return undefined;
    const pane = await this.ports.terminal.observe(id).catch(() => undefined);
    if (pane === undefined || !paneAtRest(pane)) return undefined;
    const hold = await this.paneHold(id, record);
    if (hold === 'nowhere') return 'landing_unconfirmed';
    return hold === 'composer' ? 'typed_not_submitted' : undefined;
  }

  /** Pushes the look out rather than counting it against an attempt, up to the hold ceiling. */
  private async holdOff(id: SessionId, record: SendRecord, now: number): Promise<SendRecord> {
    // Never typed is proven absent, and a person may Retry it; anything typed may still have landed.
    if (now - Date.parse(record.acceptedAt) >= this.settings.holdLimitMs)
      return record.untyped === true
        ? await this.settle(id, record, 'timed_out', 'not_delivered')
        : await this.settle(id, record, 'unaccounted', 'timeout');
    const extended = await this.patch(id, record, {
      deadlineAt: new Date(
        now + (record.untyped === true ? this.settings.untypedLookMs : this.settings.busyExtensionMs),
      ).toISOString(),
    });
    return extended ?? record;
  }

  /** A changed attempt ends this row's work before any journal or notice can use stale proof. */
  private async patch(id: SessionId, record: SendRecord, patch: SendSettlement): Promise<SendRecord | undefined> {
    const next = await this.ports.ledger.settle(id, record.sendId, patch, record);
    if (next && (next.attempt !== record.attempt || next.attemptAt !== record.attemptAt))
      throw new ChangedSendAttempt(next);
    return next;
  }

  /** A final fate, journalled, and handed back to an agent that sent it. */
  private async settle(
    id: SessionId,
    record: SendRecord,
    fate: 'unaccounted' | 'timed_out',
    reason: SendUnaccountedReason,
  ): Promise<SendRecord> {
    this.restingSince.delete(record.sendId);
    // A combined turn is ledgered once, but every sender whose message was in it is owed the news, each
    // under its own message id. The debt is written WITH the fate, in one ledger line, so no crash after
    // the fate can leave a final record that forgot whom it still had to tell.
    const audience = record.senderKind === 'agent' ? failureAudience(record) : [];
    const next =
      (await this.patch(id, record, {
        fate,
        fateAt: this.ports.clock.now(),
        unaccountedReason: reason,
        // Only a send proven absent from a session that can still take input may be retried as-is.
        retryable: fate === 'timed_out' && reason !== 'ferret_ended',
        deadlineAt: undefined,
        stuckAt: undefined,
        noticesOwed: audience.length > 0 ? audience : undefined,
      })) ?? record;
    await this.ports.repository.journal(
      id,
      fate === 'timed_out' ? 'control.send_timed_out' : 'control.send_unaccounted',
      {
        sendId: record.sendId,
        reason,
        attempt: record.attempt ?? 1,
      },
    );
    return await this.tell(id, next, audience);
  }

  /**
   * Tells each owed sender once, and crosses a member off the record only AFTER its notice was sent.
   *
   * A crash anywhere in here leaves the record owing exactly the members not yet crossed off, and the
   * boot walk replays them. A member whose notice was sent but not yet crossed off is told again under the
   * same `send-failed:<recipient>:<sendId>` key, which the notifier's send dedupes — replay can repeat a
   * notice's attempt, never its delivery. A notice that throws stays owed for the next look.
   */
  private async tell(id: SessionId, record: SendRecord, owed: readonly SendNoticeOwed[]): Promise<SendRecord> {
    const arrived = record.fate === 'delivered';
    let current = record;
    let remaining = owed;
    for (const member of owed) {
      const news = { ...current, sendId: member.sendId };
      const sent = await (arrived
        ? this.ports.notifier.arrived(member.from, id, news)
        : this.ports.notifier.notify(member.from, id, news)
      )
        .then(() => true)
        .catch(() => false);
      if (!sent) continue;
      remaining = remaining.filter(entry => entry !== member);
      current =
        (await this.patch(id, current, {
          noticesOwed: remaining.length > 0 ? remaining : undefined,
        })) ?? current;
    }
    // Said here so the look that settled the send knows, without a second read, that it left a debt behind.
    if (remaining.length > 0) this.unpaid.add(id);
    return current;
  }
}

/**
 * A final fate that still owes its senders news: an unconfirmed or timed-out send is told of, and a delivered one only as
 * the correction of such news.
 */
function owesNotices(record: SendRecord): boolean {
  return (
    (record.fate === 'unaccounted' || record.fate === 'timed_out' || record.fate === 'delivered') &&
    record.noticesOwed !== undefined &&
    record.noticesOwed.length > 0
  );
}

/**
 * Whether an agent may have been told that this send, delivered now, could not be confirmed: it was final, or it was
 * opened again since (a later attempt, an Enter pressed for it). Only a MAY: the notifier asks the sender's own ledger.
 */
function maybeToldOtherwise(record: SendRecord): boolean {
  if (record.senderKind !== 'agent') return false;
  if (record.fate === 'unaccounted' || record.fate === 'timed_out') return true;
  return isOpenSend(record) && ((record.attempt ?? 1) > 1 || (record.submitNudges ?? 0) > 0);
}

/** Who is told a send failed, and under which message id: every member of a combined turn, else its one sender. */
function failureAudience(record: SendRecord): readonly SendNoticeOwed[] {
  if (record.batch !== undefined && record.batch.length > 0)
    return record.batch.map(member => ({ from: member.from, sendId: member.queueId }));
  return record.from === undefined ? [] : [{ from: record.from, sendId: record.sendId }];
}

/**
 * Whether the session's turn clock moved after this send's current attempt reached the agent.
 *
 * A QUEUED send is measured from the moment the harness held it — the turn running then ends and the
 * next one starts on it. Any other is measured from its attempt, and only a turn that is `working`
 * counts: an idle boundary after a send typed into a composer says nothing about it. An unreadable
 * clock proves nothing, so it never withholds a retry.
 */
/** Orders a look's sends so a person's untyped send is typed before any other. */
function untypedFirst(left: SendRecord, right: SendRecord): number {
  return Number(right.untyped === true) - Number(left.untyped === true);
}

function turnStartedAfter(record: SendRecord, target: SendTarget): boolean {
  if (target.turnStateAt === undefined) return false;
  const queued = record.fate === 'queued' || record.queueProof !== undefined;
  if (!queued && target.turnState !== 'working') return false;
  const since = Date.parse(
    queued ? (record.queuedAt ?? record.attemptAt ?? record.acceptedAt) : (record.attemptAt ?? record.acceptedAt),
  );
  const changed = Date.parse(target.turnStateAt);
  return Number.isFinite(since) && Number.isFinite(changed) && changed > since;
}

/**
 * How long a ledger read waits for the look it asks for before answering with the ledger as it is.
 * Most looks settle in well under a second; this is the ceiling, not the expectation.
 */
export const SEND_READ_LOOK_BUDGET_MS = 3_000;

/**
 * A READ IS A LOOK — BOUNDED. Asking where a send went is when a fresh answer matters, so a ledger
 * read asks the tracker to look first. It used to WAIT for that look however long it took, and a look
 * reads the whole transcript and the pane behind a per-session queue: a slow one held every reader of
 * the ledger with it, and the phone that polls it showed its message as "Sending" for as long as the
 * look took. Past the budget the look carries on by itself and the reader gets the ledger now; the
 * look's own result reaches the next read, and its journal event the live feed.
 */
export async function lookBeforeReading(
  tracker: Pick<SendTracker, 'watching' | 'check'>,
  id: SessionId,
  wait: (milliseconds: number) => Promise<void>,
  budgetMs: number = SEND_READ_LOOK_BUDGET_MS,
): Promise<void> {
  if (!(await tracker.watching(id))) return;
  await Promise.race([tracker.check(id).catch(() => undefined), wait(budgetMs)]);
}

class ChangedSendAttempt extends Error {
  constructor(readonly record: SendRecord) {
    super('the send attempt changed');
  }
}

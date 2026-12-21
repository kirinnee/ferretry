import type { AttemptSettled, ChannelKind, SendPort, SendProof } from '@ferretry/core-ferrets/contract';
import type { Cancel, Clock } from '@ferretry/kernel/contract';
import { epochMs, instantFromEpochMs, milliseconds, type Instant } from '@ferretry/std';
import type { SerialExecutor } from '../../../contract/serial-ports.ts';
import {
  type Move,
  type SendEntry,
  type SendState,
  type StoredAttempt,
  lastAttempt,
  attemptText,
  moveAttempt,
  newEntry,
  nextChannel,
  startAttempt,
  stateOf,
} from './rules.ts';
import { ambiguousReason, cohortsOf, wordKey } from './words.ts';
import { exactCohorts, type PossibleRecord } from './exact-cohorts.ts';
import { compatibleProcess, withIdleFence } from './process-proof.ts';
import { EventRetry } from './event-retry.ts';

/** Arrival order is local evidence: a record cached before hand-over cannot prove a later typed send. */
export interface BufferedProof extends SendProof {
  readonly seenOrder?: number;
  readonly words?: string;
  readonly processId?: string;
  readonly position?: number;
  readonly processIdentity?: string;
  readonly at?: Instant;
}

interface CachedProof extends BufferedProof {
  readonly receivedAt: number;
}

export interface WordBarrier {
  readonly processIdentity?: string;
  readonly at: Instant;
}

/** The durable side of the ledger: whole entries, replaced in one write. A `put` resolves only once it is on disk. */
export interface AttemptStore {
  put(entry: SendEntry): Promise<void>;
  get(sendId: string): Promise<SendEntry | undefined>;
  /** Every send that is not finished, for the restart. */
  pending(): Promise<readonly SendEntry[]>;
  /** Consumed records retained on disk, including finished sends, for replay after a restart. */
  snapshot(): Promise<{
    readonly entries: readonly SendEntry[];
    readonly wordsUntrusted: number | null;
    readonly wordBarrier?: WordBarrier | null;
    readonly proofGapUntil?: Instant | null;
    readonly sourceGapThrough?: number;
    readonly proofs: readonly BufferedProof[];
    readonly consumedRecords?: readonly string[];
  }>;
  /** One durable line for the whole cohort and optional word-trust barrier. */
  putGroup(
    entries: readonly SendEntry[],
    wordsUntrusted?: number | null,
    wordBarrier?: WordBarrier | null,
    proofGapUntil?: Instant | null,
    sourceGapThrough?: number,
  ): Promise<void>;
  updateProofs(add: readonly BufferedProof[], remove: readonly string[]): Promise<void>;
}

/** What looking for the send in the harness's own record found (S-6): never a guess. */
export type Evidence =
  | { readonly kind: 'found'; readonly key?: string; readonly proof?: SendProof }
  | { readonly kind: 'absent' }
  | { readonly kind: 'unknown' };

/** Where the evidence comes from: Codex `thread/turns/list`, the out journal, the transcript, the conversation. */
export interface AttemptEvidence {
  look(query: { readonly sendId: string; readonly attempt: StoredAttempt; readonly text: string }): Promise<Evidence>;
}

/** The words of a record the tail has seen, so a typed send can be linked to the harness's own id for it. */
export interface RecordTexts {
  textOf(recordId: string): string | undefined;
  /** Stable transcript/process identity and ordered position, when the adapter can prove them. */
  sourceOf?(recordId: string):
    | {
        readonly processId: string;
        readonly position: number;
        readonly processIdentity?: string;
        readonly at?: Instant;
      }
    | undefined;
}

export interface AttemptLedgerDeps {
  readonly port: SendPort;
  readonly store: AttemptStore;
  readonly evidence: AttemptEvidence;
  readonly texts: RecordTexts;
  readonly clock: Pick<Clock, 'nowMs' | 'after'>;
  readonly serial: SerialExecutor;
  /** How long an acked send waits for the harness's own record before it is `unconfirmed` (S-5). */
  readonly proofWindowMs: number;
  /** Whether bytes may leave now. Closed (a host link is down), a send stays `prepared` and held (H18). */
  readonly gate?: { open(): boolean };
  /** Ownership/order is checked in this ledger's own lane, immediately before the durable handed move. */
  readonly beforeHand?: (sendId: string) => Promise<boolean>;
  /** A native attempt keeps the full prose; only a prepared typed attempt reserves its real pointer. */
  readonly prepareTyped?: (entry: SendEntry) => Promise<{ readonly text: string; readonly matchWords: string }>;
  /** Absent only for callers without process fencing. An unreadable current process leaves the send prepared. */
  readonly processIdentity?: () => Promise<string | undefined>;
  /** Positive own-words idle looks, before the new hand; a failed or busy look never withholds that hand. */
  readonly idleBeforeHand?: (
    processIdentity: string,
    candidates: readonly SendEntry[],
  ) => Promise<readonly { readonly sendId: string; readonly at: Instant }[]>;
  /** Told of a result or proof the ledger cannot place. Never an error and never a reason to send again. */
  readonly onAnomaly?: (note: string) => void;
  readonly cohortLimit?: number;
  /**
   * How long a handed attempt waits for its channel's settlement before the ledger runs the same recovery a restart runs
   * (the evidence rules: proven, proven absent, or not confirmed; never a blind retry). Defaults to 60 s.
   */
  readonly settleWindowMs?: number;
  /** Native composition requires exact keys; unresolved native words still reserve compatible typed records. */
  readonly nativeKeysOnly?: true;
  /** FIFO may be enabled only for a harness whose typed transcript ordering was verified. */
  readonly process?: { readonly id: string; readonly orderedTyped: boolean };
}

export interface SendRequest {
  readonly sendId: string;
  readonly text: string;
  readonly order: readonly ChannelKind[];
  /** Fingerprint of the same masked representation the transcript records, kept apart from outbound words. */
  readonly matchWords?: string;
}

export interface SendStatus {
  readonly sendId: string;
  readonly state: SendState;
  readonly attempts: readonly StoredAttempt[];
}

interface IdleFact {
  readonly sendId: string;
  readonly at: Instant;
}

const SEEN_LIMIT = 256;
const KEYS_LIMIT = 1024;
const SHARED_TURN = 'the harness put this send in a turn that already carries another, and it shows one proof per turn';
const NO_PROOF = 'the harness did not show the message in time';
const COULD_NOT_TELL = 'could not tell whether the message left';
const PROVEN_ABSENT = 'proven absent';
const WORDS_UNTRUSTED = 'too many unanswered messages to tell which one this is';
const COHORT_LIMIT = 256;
/** Twice the Tail send lane's own 30 s deadline: a settlement later than this is lost, not slow. */
const SETTLE_WINDOW_MS = 60_000;
const NO_SETTLEMENT = 'the channel did not report back whether it took the message';
const DRAINED_SOURCE = 'the harness stopped and its transcript was read to the end';

/**
 * The attempt ledger for ONE ferret (FT-13): hands each send to the ferret's tail one attempt at a time over the Send
 * port and keeps S-1…S-8. A send reaches a second channel only when the first provably did not take it (S-4, S-6);
 * every other doubt ends as `unconfirmed` and the person decides (S-5). This ferret's ledger owns its serial executor:
 * proof assignment and disk writes are exclusive, so concurrent answers cannot consume one record twice.
 *
 * The proof key is the id the harness carries: a channel send's wrapper `send_id`, a Codex client message id (the turn id
 * only for a message without one), and for a TYPED send
 * the Claude user-message uuid, which the ledger links by the words of the record the proof names.
 */
export class AttemptLedger {
  private readonly timers = new Map<string, Cancel>();
  /** One settlement deadline per handed attempt; its recovery is the restart's recovery. */
  private readonly handedTimers = new Map<string, Cancel>();
  /** The gate was seen closed since the last time handed attempts were recovered. */
  private gateWasDown = false;
  /** Proofs that came before the ack that makes them matchable, oldest first. */
  private readonly seen: CachedProof[] = [];
  /** Acked sends waiting for the harness to show them, oldest first. */
  private readonly awaited = new Map<string, string | undefined>();
  /** Every proof key an attempt has carried lately, so a second send in one Codex turn is known (S-5). */
  private readonly keys = new Map<string, string>();
  private readonly records = new Set<string>();
  private restored = false;
  private sequence = 0;
  /** Before the first checked replay, local receipt orders are relative to the durable history still to be read. */
  private sequenceBase: number | undefined;
  private wordsUntrusted: number | null = null;
  private wordBarrier: WordBarrier | null = null;
  /** An evicted unidentified receipt forbids negative ordering evidence for its remaining window, also after restart. */
  private proofGapUntil: Instant | null = null;
  /** Source loss permanently blocks negative proof for earlier hands, without copying their prose. */
  private sourceGapThrough = 0;
  private dirty = false;
  private readonly persistedProofs = new Map<string, BufferedProof>();
  private readonly unsubscribe: readonly (() => void)[];
  private readonly events: EventRetry;
  private insideEvent = false;
  private readonly deferredOvertaking = new Map<string, BufferedProof>();
  private readonly lateConflicts = new Set<string>();
  private pendingSourceGap: { readonly through: number; readonly beforeReplay: boolean } | undefined;

  constructor(private readonly deps: AttemptLedgerDeps) {
    this.events = new EventRetry(
      deps.clock,
      () => deps.onAnomaly?.('an attempt ledger event could not be committed; it remains queued for retry'),
      async () => {
        const pending = await this.run(async () => {
          if ((await deps.store.pending()).length === 0) return false;
          const until = instantFromEpochMs(deps.clock.nowMs() + deps.proofWindowMs);
          await deps.store.putGroup([], undefined, undefined, until);
          this.proofGapUntil = until;
          return true;
        });
        if (pending) await this.recover();
      },
      () => this.recheckOvertaken(),
    );
    this.unsubscribe = [
      deps.port.onSettled(settled => this.events.enqueue(retrying => this.settled(settled, retrying))),
      deps.port.onProof(proof => {
        const heard = { ...proof, seenOrder: ++this.sequence };
        const beforeReplay = this.sequenceBase === undefined;
        const receivedAt = deps.clock.nowMs();
        this.events.enqueue(() => this.proof(heard, receivedAt, beforeReplay));
      }),
    ];
  }

  /** Stops listening and cancels every proof timer. An unfinished send stays on disk for the next start. */
  dispose(): void {
    this.events.dispose();
    for (const stop of this.unsubscribe) stop();
    for (const cancel of this.timers.values()) cancel();
    this.timers.clear();
    for (const cancel of this.handedTimers.values()) cancel();
    this.handedTimers.clear();
  }

  /** Makes a send, or says where an earlier one with the same id stands: the same id is never a second message. */
  send(request: SendRequest): Promise<SendStatus> {
    return this.run(async () => {
      if ((await this.deps.store.get(request.sendId)) === undefined)
        await this.begin({
          ...newEntry(request.sendId, request.text, request.order),
          ...(request.matchWords === undefined ? {} : { matchWords: request.matchWords }),
        });
      return statusOf((await this.deps.store.get(request.sendId)) as SendEntry);
    });
  }

  async status(sendId: string): Promise<SendStatus | undefined> {
    const entry = await this.deps.store.get(sendId);
    return entry === undefined ? undefined : statusOf(entry);
  }

  /** Hands over every send held while the gate was closed. Call it when the gate opens. */
  async release(): Promise<void> {
    await this.run(async () => {
      // A host link that went away and came back cannot be trusted to still owe a settlement: recover like a restart.
      const open = this.deps.gate?.open() !== false;
      const cycled = open && this.gateWasDown;
      if (cycled) await this.eachPending(entry => this.recoverHanded(entry));
      this.gateWasDown = !open;
      await this.eachPending(async entry => {
        if (lastAttempt(entry)?.phase === 'prepared') await this.hand(entry);
      });
    });
  }

  /** The same recovery an explicit `recover()` gives a handed attempt. A settlement that came meanwhile is left alone. */
  private async recoverHanded(entry: SendEntry): Promise<void> {
    const last = lastAttempt(entry);
    // An unknown append may have committed before its compaction failed; finish that recovery on retry.
    if (last?.phase === 'unknown') return await this.unknown(entry);
    if (last?.phase !== 'handed') return;
    await this.unknown(await this.move(entry, last.n, 'unknown', { reason: NO_SETTLEMENT }));
  }

  private armHanded(sendId: string, n: number, afterMs: number): void {
    this.cancelHanded(sendId);
    this.handedTimers.set(
      sendId,
      this.deps.clock.after(milliseconds(Math.max(0, afterMs)), () =>
        this.events.enqueue(() => this.settlementDue(sendId, n)),
      ),
    );
  }

  private cancelHanded(sendId: string): void {
    this.handedTimers.get(sendId)?.();
    this.handedTimers.delete(sendId);
  }

  private async settlementDue(sendId: string, n: number): Promise<void> {
    await this.run(async () => {
      const entry = await this.deps.store.get(sendId);
      if (entry !== undefined && lastAttempt(entry)?.n === n) await this.recoverHanded(entry);
    }, true);
  }

  /** A handed attempt found on disk (a restart, or a write that failed after its append) gets its deadline from its own time. */
  private async armHandedFromDisk(): Promise<void> {
    for (const entry of await this.deps.store.pending()) {
      const last = lastAttempt(entry);
      if (last?.phase !== 'handed' || this.handedTimers.has(entry.sendId)) continue;
      const due = epochMs(last.handedAt ?? last.at) + (this.deps.settleWindowMs ?? SETTLE_WINDOW_MS);
      this.armHanded(entry.sendId, last.n, Number.isFinite(due) ? due - this.deps.clock.nowMs() : 0);
    }
  }

  /** After a restart: carries every unfinished send on from what is on disk, never from a guess (S-2, S-6). */
  async recover(): Promise<void> {
    await this.run(async () => {
      // Register every keyed owner before any recovered typed send can take a cached words proof.
      for (const entry of await this.deps.store.pending()) {
        const last = lastAttempt(entry);
        if (last?.phase === 'acked') this.remember(entry, last);
      }
      await this.eachPending(entry => this.resume(entry));
    });
  }

  /** A followed source lost records. Keep this fact through failed writes and event overflow until it is durable. */
  sourceGap(): void {
    this.pendingSourceGap = { through: ++this.sequence, beforeReplay: this.sequenceBase === undefined };
    this.events.enqueue(() => this.run(async () => undefined, true));
  }

  private async flushSourceGap(): Promise<void> {
    const fact = this.pendingSourceGap;
    if (fact === undefined) return;
    const through = fact.through + (fact.beforeReplay ? (this.sequenceBase ?? 0) : 0);
    const affected = (await this.deps.store.pending()).some(entry => {
      const last = lastAttempt(entry);
      return (
        last?.channel === 'typed' &&
        ['handed', 'acked', 'unknown', 'unconfirmed'].includes(last.phase) &&
        (last.handedOrder ?? 0) <= through
      );
    });
    if (affected && through > this.sourceGapThrough) {
      await this.deps.store.putGroup([], undefined, undefined, undefined, through);
      this.sourceGapThrough = through;
    }
    if (this.pendingSourceGap === fact) this.pendingSourceGap = undefined;
  }

  private negativeBlocked(attempt: StoredAttempt | undefined): boolean {
    return this.sourceGapThrough > 0 && (attempt?.handedOrder ?? 0) <= this.sourceGapThrough;
  }

  /** The caller proved this process gone, detach acknowledged and its final transcript read empty. */
  drained(processId: string): Promise<void> {
    return this.run(async () => {
      const snapshot = await this.deps.store.snapshot();
      const marked = snapshot.entries
        .filter(
          entry =>
            lastAttempt(entry)?.sourceDrained !== true &&
            !this.negativeBlocked(lastAttempt(entry)) &&
            lastAttempt(entry)?.channel === 'typed' &&
            ['handed', 'acked', 'unknown', 'unconfirmed'].includes(lastAttempt(entry)?.phase ?? '') &&
            lastAttempt(entry)?.processId === processId,
        )
        .map(entry => ({
          ...entry,
          attempts: entry.attempts.map((attempt, index) =>
            index === entry.attempts.length - 1 ? { ...attempt, sourceDrained: true as const } : attempt,
          ),
        }));
      if (marked.length > 0) {
        await this.putMetadata(marked);
        this.dirty = true;
      }
    });
  }

  private async finishDrained(): Promise<void> {
    const pending = await this.deps.store.pending();
    const sources = new Set(
      pending.flatMap(entry =>
        lastAttempt(entry)?.sourceDrained === true && lastAttempt(entry)?.processId !== undefined
          ? [lastAttempt(entry)!.processId!]
          : [],
      ),
    );
    for (const source of sources) {
      const settled = pending.filter(entry => {
        const last = lastAttempt(entry);
        return (
          last?.processId === source &&
          last.sourceDrained === true &&
          !this.negativeBlocked(last) &&
          (last.phase === 'acked' ||
            last.phase === 'unknown' ||
            (last.phase === 'unconfirmed' && last.reason !== DRAINED_SOURCE))
        );
      });
      await this.closeCandidates(settled, source, Infinity, DRAINED_SOURCE);
    }
  }

  /** The positive look is a border for later records; it never reassigns an earlier possible receipt. */
  idle(processIdentity: string, facts: readonly IdleFact[]): Promise<void> {
    return this.run(async () => this.rememberIdle(processIdentity, await this.deps.store.pending(), facts));
  }

  /** Called only after one positive whole-empty idle look of this process; its old empty PTY frame never suffices. */
  resetWordsAfterIdle(witness: {
    readonly processIdentity: string;
    readonly at: Instant;
    readonly queueEmpty: true;
  }): Promise<boolean> {
    return this.run(async () => {
      if (
        this.wordsUntrusted === null ||
        this.wordBarrier?.processIdentity === undefined ||
        this.wordBarrier.processIdentity === witness.processIdentity ||
        witness.queueEmpty !== true ||
        !Number.isFinite(epochMs(witness.at)) ||
        !Number.isFinite(epochMs(this.wordBarrier.at)) ||
        epochMs(witness.at) > epochMs(this.now()) ||
        epochMs(witness.at) <= epochMs(this.wordBarrier.at)
      )
        return false;
      const pending = await this.deps.store.pending();
      await this.rememberIdle(
        witness.processIdentity,
        pending,
        pending.map(entry => ({ sendId: entry.sendId, at: witness.at })),
      );
      await this.deps.store.putGroup([], null, null);
      this.wordsUntrusted = null;
      this.wordBarrier = null;
      this.dirty = true;
      return true;
    });
  }

  private async rememberIdle(
    processIdentity: string,
    entries: readonly SendEntry[],
    facts: readonly IdleFact[],
  ): Promise<void> {
    const updated = entries.flatMap(item => {
      const fact = facts.find(fact => fact.sendId === item.sendId);
      const last = lastAttempt(item);
      if (
        fact === undefined ||
        item.words === undefined ||
        last?.processIdentity === undefined ||
        last.processIdentity === processIdentity
      )
        return [];
      const idleFences = withIdleFence(last.idleFences, { processIdentity, at: fact.at });
      if (idleFences === last.idleFences) return [];
      return [
        { ...item, attempts: item.attempts.map(attempt => (attempt === last ? { ...attempt, idleFences } : attempt)) },
      ];
    });
    if (updated.length > 0) {
      await this.putMetadata(updated);
      this.dirty = true;
    }
  }

  /** Independent facts/reasons need no cohort commit. Keep each original in its own bounded state record. */
  private async putMetadata(entries: readonly SendEntry[]): Promise<void> {
    for (const entry of entries) {
      await this.deps.store.put(entry);
      this.dirty = true;
    }
  }

  private async eachPending(work: (entry: SendEntry) => Promise<unknown>): Promise<void> {
    for (const listed of await this.deps.store.pending()) {
      const entry = await this.deps.store.get(listed.sendId);
      if (entry !== undefined) await work(entry);
    }
  }

  private async resume(entry: SendEntry): Promise<void> {
    const last = lastAttempt(entry);
    if (last === undefined || last.phase === 'refused') await this.begin(entry);
    else if (last.phase === 'prepared') await this.hand(entry);
    else if (last.phase === 'handed') await this.unknown(await this.move(entry, last.n, 'unknown'));
    else if (last.phase === 'unknown') await this.unknown(entry);
    else if (last.phase === 'acked') await this.reawait(entry, last);
  }

  /** An acked send found after a restart: ask the evidence once, then wait out what is left of the window. */
  private async reawait(entry: SendEntry, last: StoredAttempt): Promise<void> {
    this.remember(entry, last);
    const found = await this.look(entry, last);
    if (found.kind === 'found' && found.proof !== undefined) {
      await this.cache(found.proof);
      await this.drainProofs();
      if (!this.awaited.has(entry.sendId)) return;
    }
    const left = epochMs(last.at) + this.deps.proofWindowMs - this.deps.clock.nowMs();
    if (left <= 0) await this.move(entry, last.n, 'unconfirmed', { reason: NO_PROOF });
    else this.arm(entry.sendId, last.n, left);
  }

  // ---- handing over ----------------------------------------------------------------------------------------------

  private async begin(entry: SendEntry): Promise<SendEntry> {
    const started = startAttempt(entry, this.now());
    if (!started.ok) return entry;
    const prepared = { ...started.value, words: entry.matchWords ?? wordKey(entry.text ?? '') };
    await this.deps.store.put(prepared); // S-2: prepared is on disk before any byte leaves.
    this.dirty = true;
    return this.hand(prepared);
  }

  private async hand(entry: SendEntry): Promise<SendEntry> {
    if (this.deps.gate?.open() === false) return entry;
    if ((await this.deps.beforeHand?.(entry.sendId)) === false) return entry;
    const prepared = lastAttempt(entry);
    let payloadChanged = false;
    if (prepared?.channel === 'typed' && prepared.typedText === undefined && this.deps.prepareTyped !== undefined) {
      const payload = await this.deps.prepareTyped(entry);
      entry = {
        ...entry,
        words: payload.matchWords,
        attempts: entry.attempts.map(attempt =>
          attempt === prepared ? { ...attempt, typedText: payload.text, typedWords: payload.matchWords } : attempt,
        ),
      };
      payloadChanged = true;
    }
    const processIdentity = await this.deps.processIdentity?.();
    if (this.deps.processIdentity !== undefined && processIdentity === undefined) {
      if (payloadChanged) {
        await this.deps.store.put(entry);
        this.dirty = true;
      }
      return entry;
    }
    const n = (lastAttempt(entry) as StoredAttempt).n;
    // `handed` is on disk too, so a restart that finds it knows bytes MAY have left, and looks (S-6).
    const order = ++this.sequence;
    const processId = this.deps.process?.id ?? 'unscoped';
    const words = lastAttempt(entry)?.typedWords ?? entry.words ?? wordKey(entry.text ?? '');
    const pending = await this.deps.store.pending();
    if (processIdentity !== undefined && this.deps.idleBeforeHand !== undefined) {
      const older = pending.filter(item => {
        const attempt = lastAttempt(item);
        return (
          item.sendId !== entry.sendId &&
          item.words === words &&
          attempt?.processIdentity !== undefined &&
          attempt.processIdentity !== processIdentity &&
          !attempt.idleFences?.some(fence => fence.processIdentity === processIdentity)
        );
      });
      if (older.length > 0) {
        const facts = await this.deps.idleBeforeHand(processIdentity, older).catch(() => []);
        await this.rememberIdle(processIdentity, older, facts);
      }
    }
    const groups = new Set(
      (await this.deps.store.pending()).flatMap(item => {
        if (item.sendId === entry.sendId || item.words === undefined) return [];
        const last = lastAttempt(item);
        const fence = last?.idleFences?.find(fence => fence.processIdentity === processIdentity);
        // Old records keep their claims. A positively fenced process consumes no capacity for future records here.
        if (
          processIdentity !== undefined &&
          last?.processIdentity !== undefined &&
          last.processIdentity !== processIdentity &&
          fence !== undefined &&
          Number.isFinite(epochMs(fence.at)) &&
          epochMs(fence.at) <= epochMs(this.now())
        )
          return [];
        return [item.words];
      }),
    );
    if (
      this.wordsUntrusted !== null ||
      (!groups.has(words) && groups.size >= (this.deps.cohortLimit ?? COHORT_LIMIT))
    ) {
      this.wordsUntrusted = order;
      this.wordBarrier = { at: this.now(), ...(processIdentity === undefined ? {} : { processIdentity }) };
      await this.deps.store.putGroup([], order, this.wordBarrier); // Persist loss of word attribution BEFORE bytes may leave.
    }
    // The deadline is armed BEFORE the append: a write that fails after it committed still leaves a handed attempt on disk.
    this.armHanded(entry.sendId, n, this.deps.settleWindowMs ?? SETTLE_WINDOW_MS);
    let handed: SendEntry;
    try {
      handed = await this.move(entry, n, 'handed', {
        handedOrder: order,
        processId,
        ...(processIdentity === undefined ? {} : { processIdentity }),
        handedAt: this.now(),
        orderedTyped: this.deps.process?.orderedTyped ?? false,
        words: this.wordsUntrusted === null ? words : null,
      });
    } catch (error) {
      this.armHanded(entry.sendId, n, 0); // no bytes left; the recovery tick asks the evidence whether the append stood.
      throw error;
    }
    try {
      await this.deps.port.deliver({
        sendId: entry.sendId,
        attempt: lastAttempt(handed) as StoredAttempt,
        text: attemptText(entry),
      });
    } catch {
      await this.unknown(await this.move(handed, n, 'unknown'));
    }
    return handed;
  }

  // ---- what the tail says ----------------------------------------------------------------------------------------

  private settled(settled: AttemptSettled, retrying = false): Promise<void> {
    return this.run(async () => {
      const entry = await this.deps.store.get(settled.sendId);
      const last = entry === undefined ? undefined : lastAttempt(entry);
      const { result } = settled;
      if (
        entry !== undefined &&
        last?.n === settled.n &&
        last.phase === 'unconfirmed' &&
        (result.result === 'acked' || result.result === 'unknown') &&
        result.key !== undefined
      ) {
        await this.lateKey(entry, last, result.key);
        return;
      }
      if (retrying && entry !== undefined && last !== undefined && last.n >= settled.n && last.phase !== 'handed') {
        // A previous write may have committed before later bookkeeping failed. Resume from disk, never replay bytes.
        if (last.phase === 'acked') await this.afterAck(entry);
        else if (last.phase === 'unknown') await this.unknown(entry);
        else if (last.phase === 'refused') await this.refused(entry);
        else if (last.phase === 'prepared') await this.hand(entry);
        return;
      }
      if (entry === undefined || last === undefined || last.n !== settled.n || last.phase !== 'handed') {
        this.deps.onAnomaly?.(`an answer for ${settled.sendId} attempt ${settled.n} was not for a handed attempt`);
        return;
      }
      if (result.result === 'acked') await this.acked(entry, result.key);
      else if (result.result === 'refused')
        await this.refused(await this.move(entry, last.n, 'refused', { reason: result.reason }));
      else
        await this.unknown(
          await this.move(entry, last.n, 'unknown', {
            reason: result.reason,
            ...('key' in result && typeof result.key === 'string' ? { key: result.key } : {}),
          }),
        );
    }, true);
  }

  /** A late answer adds only an exact name: uncertainty stays until the harness supplies its canonical receipt. */
  private async lateKey(entry: SendEntry, last: StoredAttempt, key: string): Promise<void> {
    const owner = this.keys.get(key);
    if ((last.key !== undefined && last.key !== key) || (owner !== undefined && owner !== entry.sendId)) {
      const id = JSON.stringify([entry.sendId, last.n]);
      if (!this.lateConflicts.has(id)) {
        this.lateConflicts.add(id);
        if (this.lateConflicts.size > KEYS_LIMIT) this.lateConflicts.delete(this.lateConflicts.values().next().value!);
        this.deps.onAnomaly?.(`a late answer for ${entry.sendId} attempt ${last.n} carried a conflicting key`);
      }
      return;
    }
    let updated = entry;
    if (last.key === undefined) {
      const { words: _words, ...rest } = entry;
      updated = {
        ...(this.nativeReservation(entry) ? entry : rest),
        attempts: [...entry.attempts.slice(0, -1), { ...last, key }],
      };
      await this.deps.store.put(updated);
      this.dirty = true;
    }
    this.note(key, entry.sendId);
    const found = await this.look(updated, lastAttempt(updated)!);
    if (found.kind === 'found' && found.proof?.key === key) await this.cache(found.proof);
  }

  /** S-4: the next channel, same send. When none is left the send is refused and nothing is kept of its words. */
  private async refused(entry: SendEntry): Promise<void> {
    if (nextChannel(entry) !== undefined) await this.begin(entry);
  }

  /** S-6: look for evidence, never guess. Found: it was taken. Proven absent: the next channel. Else: unconfirmed. */
  private async unknown(entry: SendEntry): Promise<void> {
    const last = lastAttempt(entry) as StoredAttempt;
    if (last.key !== undefined) this.note(last.key, entry.sendId);
    const found = await this.look(entry, last);
    if (found.kind === 'absent')
      await this.refused(await this.move(entry, last.n, 'refused', { reason: PROVEN_ABSENT }));
    else if (found.kind === 'unknown')
      await this.move(entry, last.n, 'unconfirmed', {
        reason: this.wordsUntrusted !== null && last.key === undefined ? WORDS_UNTRUSTED : COULD_NOT_TELL,
      });
    else await this.acked(entry, last.key ?? found.key ?? found.proof?.key, found.proof);
  }

  private async look(entry: SendEntry, attempt: StoredAttempt): Promise<Evidence> {
    try {
      return await this.deps.evidence.look({ sendId: entry.sendId, attempt, text: entry.text ?? '' });
    } catch {
      return { kind: 'unknown' };
    }
  }

  /** The channel took it, so it is never sent again (S-5). Now it waits for the harness to show it. */
  private async acked(entry: SendEntry, key: string | undefined, proof?: SendProof): Promise<void> {
    const n = (lastAttempt(entry) as StoredAttempt).n;
    const ackedOrder = ++this.sequence;
    const moved = await this.move(entry, n, 'acked', { ackedOrder, ...(key === undefined ? {} : { key }) });
    await this.afterAck(moved, proof);
  }

  private async afterAck(moved: SendEntry, proof?: SendProof): Promise<void> {
    const attempt = lastAttempt(moved) as StoredAttempt;
    const { n, key, ackedOrder } = attempt;
    const entry = moved;
    const sharer = key === undefined ? undefined : this.keys.get(key);
    if (sharer !== undefined && sharer !== entry.sendId) {
      // One proof per turn: this send can never be proven, so the person decides now, not after the window.
      this.deps.onAnomaly?.(`${entry.sendId} shares a turn key with ${sharer}`);
      await this.move(moved, n, 'unconfirmed', { reason: SHARED_TURN });
      return;
    }
    this.remember(moved, lastAttempt(moved) as StoredAttempt);
    if (proof !== undefined) await this.cache(proof);
    if (key === undefined && lastAttempt(moved)?.channel === 'typed' && this.wordsUntrusted !== null) {
      await this.deps.store.putGroup([], ackedOrder);
      this.wordsUntrusted = ackedOrder ?? this.wordsUntrusted;
      await this.move(moved, n, 'unconfirmed', { reason: WORDS_UNTRUSTED });
      return;
    }
    const left = epochMs(attempt.at) + this.deps.proofWindowMs - this.deps.clock.nowMs();
    if (left <= 0) await this.move(moved, n, 'unconfirmed', { reason: NO_PROOF });
    else this.arm(entry.sendId, n, left);
  }

  // ---- what the harness shows ------------------------------------------------------------------------------------

  private proof(proof: BufferedProof, receivedAt: number, beforeReplay: boolean): Promise<void> {
    return this.run(
      async () =>
        this.cache(
          { ...proof, seenOrder: (proof.seenOrder ?? 0) + (beforeReplay ? (this.sequenceBase ?? 0) : 0) },
          false,
          receivedAt,
        ),
      true,
    );
  }

  private async cache(proof: BufferedProof, restored = false, receivedAt = this.deps.clock.nowMs()): Promise<void> {
    if (this.records.has(proof.recordId)) return;
    const duplicate = this.seen.find(candidate => candidate.recordId === proof.recordId && candidate.key === proof.key);
    const prior = this.seen.find(candidate => candidate.recordId === proof.recordId);
    const pending = await this.deps.store.pending();
    const known = this.keys.get(proof.key);
    const owned = known === undefined ? undefined : await this.deps.store.get(known);
    if (pending.length === 0 && owned === undefined) return;
    const text =
      prior?.words === undefined && !(restored && proof.words !== undefined)
        ? this.deps.texts.textOf(proof.recordId)
        : undefined;
    const words =
      prior?.words ?? (restored ? proof.words : undefined) ?? (text === undefined ? undefined : wordKey(text));
    const fresh = restored && proof.processId !== undefined ? proof : this.deps.texts.sourceOf?.(proof.recordId);
    const source = {
      ...((prior?.processId ?? fresh?.processId) === undefined
        ? {}
        : { processId: prior?.processId ?? fresh?.processId }),
      ...((prior?.position ?? fresh?.position) === undefined ? {} : { position: prior?.position ?? fresh?.position }),
      ...((prior?.processIdentity ?? fresh?.processIdentity) === undefined
        ? {}
        : { processIdentity: prior?.processIdentity ?? fresh?.processIdentity }),
      ...((prior?.at ?? fresh?.at) === undefined ? {} : { at: prior?.at ?? fresh?.at }),
    };
    if (duplicate !== undefined) {
      if (
        duplicate.words === words &&
        duplicate.processId === source?.processId &&
        duplicate.position === source.position &&
        duplicate.processIdentity === source.processIdentity &&
        duplicate.at === source.at
      )
        return;
      this.seen.splice(this.seen.indexOf(duplicate), 1);
      this.dirty = true;
    }
    const cached = {
      key: proof.key,
      recordId: proof.recordId,
      via: proof.via,
      ...(words === undefined ? {} : { words }),
      ...source,
    };
    const seenOrder = prior?.seenOrder ?? proof.seenOrder ?? (restored ? 0 : ++this.sequence);
    const candidate = { ...cached, seenOrder };
    const handed = pending.some(entry => lastAttempt(entry)?.phase === 'handed');
    if (
      !(
        owned !== undefined &&
        lastAttempt(owned)?.key === proof.key &&
        ['acked', 'unknown', 'unconfirmed'].includes(lastAttempt(owned)?.phase ?? '')
      ) &&
      !this.relevant(cached, pending) &&
      !this.awaitsText(candidate, pending) &&
      !handed
    )
      return;
    this.sequence = Math.max(this.sequence, seenOrder);
    if (this.seen.length >= SEEN_LIMIT) {
      const until = instantFromEpochMs(this.deps.clock.nowMs() + this.deps.proofWindowMs);
      await this.deps.store.putGroup([], undefined, undefined, until);
      this.proofGapUntil = until;
      this.seen.shift();
    }
    this.seen.push({ ...candidate, receivedAt: prior?.receivedAt ?? receivedAt });
    this.seen.sort((a, b) => (a.seenOrder ?? 0) - (b.seenOrder ?? 0));
    this.dirty = true;
  }

  private awaitsText(proof: BufferedProof, pending: readonly SendEntry[]): boolean {
    return (
      proof.words === undefined &&
      pending.some(entry => {
        const attempt = lastAttempt(entry);
        return (
          attempt?.channel === 'typed' &&
          ['handed', 'acked', 'unknown'].includes(attempt.phase) &&
          (proof.seenOrder ?? 0) > (attempt.handedOrder ?? 0) &&
          // Missing source metadata is doubt, never grounds for closing a candidate.
          (proof.at === undefined || compatibleProcess(attempt, proof))
        );
      })
    );
  }

  private relevant(proof: BufferedProof, pending: readonly SendEntry[]): boolean {
    return pending.some(
      entry =>
        entry.sendId === proof.key ||
        lastAttempt(entry)?.key === proof.key ||
        (proof.words !== undefined &&
          entry.words === proof.words &&
          compatibleProcess(lastAttempt(entry) ?? {}, proof)),
    );
  }

  private async drainProofs(): Promise<void> {
    // Reserve every keyed owner first, even when the words match an older typed send.
    for (const proof of [...this.seen]) {
      if (this.records.has(proof.recordId)) continue;
      const owner = [...this.awaited].find(([, key]) => key === proof.key)?.[0] ?? this.keys.get(proof.key);
      if (owner === undefined) continue;
      const entry = await this.deps.store.get(owner);
      const last = entry === undefined ? undefined : lastAttempt(entry);
      if (entry !== undefined && last?.key === proof.key && (last.phase === 'acked' || last.phase === 'unconfirmed'))
        await this.proveGroup([entry], [proof]);
    }
    if (this.wordsUntrusted !== null) return;
    const entries = (await this.deps.store.pending()).filter(
      entry =>
        entry.words !== undefined &&
        ['handed', 'acked', 'unknown', 'unconfirmed'].includes(lastAttempt(entry)?.phase ?? ''),
    );
    const byId = new Map(entries.map(entry => [entry.sendId, entry]));
    const possible = new Map<string, string[]>();
    const available = new Map<string, BufferedProof>();
    for (const entry of entries) {
      for (const proof of this.wordProofs(entry)) {
        available.set(proof.recordId, proof);
        const owners = possible.get(proof.recordId) ?? [];
        owners.push(entry.sendId);
        possible.set(proof.recordId, owners);
      }
    }
    const unansweredWords = new Set(
      entries.filter(entry => lastAttempt(entry)?.phase === 'handed').map(entry => entry.words),
    );
    const groups = exactCohorts(
      entries.map(entry => ({
        sendId: entry.sendId,
        ready:
          !unansweredWords.has(entry.words) &&
          ['acked', 'unconfirmed'].includes(lastAttempt(entry)?.phase ?? '') &&
          (this.deps.nativeKeysOnly !== true || lastAttempt(entry)?.channel === 'typed'),
      })),
      [...possible].map(([recordId, sendIds]): PossibleRecord => ({ recordId, sendIds })),
    );
    for (const group of groups) {
      const members = group.sendIds.map(id => byId.get(id)!);
      if (group.assignment !== undefined) {
        const proofs = members.map(entry => available.get(group.assignment!.get(entry.sendId)!)!);
        await this.proveGroup(members, proofs);
      } else if (members.length > 1) {
        const reason =
          members.length > 32
            ? 'too many compatible sends to attribute their records exactly'
            : ambiguousReason(members.length, group.recordIds.length);
        const revised = members
          .filter(
            entry =>
              lastAttempt(entry)?.phase === 'unconfirmed' &&
              lastAttempt(entry)?.sourceDrained !== true &&
              lastAttempt(entry)?.sourceClosedAfter === undefined &&
              lastAttempt(entry)?.reason !== reason,
          )
          .map(entry => this.withReason(entry, reason));
        if (revised.length > 0) await this.putMetadata(revised);
      }
    }
  }

  private wordProofs(entry: SendEntry): BufferedProof[] {
    const distinct = new Map<string, BufferedProof>();
    for (const proof of this.seen) {
      if (this.records.has(proof.recordId) || this.keys.has(proof.key)) continue;
      if ((proof.seenOrder ?? 0) <= (lastAttempt(entry)?.handedOrder ?? 0)) continue;
      if (proof.words === undefined || proof.words !== entry.words) continue;
      if (!compatibleProcess(lastAttempt(entry) ?? {}, proof)) continue;
      const { receivedAt: _receivedAt, ...persistable } = proof;
      distinct.set(proof.recordId, persistable);
    }
    return [...distinct.values()];
  }

  private async proveGroup(entries: readonly SendEntry[], proofs: readonly SendProof[]): Promise<void> {
    const moved = entries.map((entry, at) => {
      const proof = proofs[at] as SendProof;
      const result = moveAttempt(entry, (lastAttempt(entry) as StoredAttempt).n, 'proven', this.now(), {
        key: proof.key,
        recordId: proof.recordId,
      });
      if (!result.ok) throw new Error(result.error);
      return result.value;
    });
    await this.deps.store.putGroup(moved);
    for (let at = 0; at < entries.length; at += 1) {
      const entry = entries[at] as SendEntry;
      const proof = proofs[at] as SendProof;
      this.noteRecord(proof.recordId);
      this.cancel(entry.sendId);
      this.awaited.delete(entry.sendId);
      this.note(proof.key, entry.sendId);
    }
    for (let at = this.seen.length - 1; at >= 0; at -= 1)
      if (this.records.has((this.seen[at] as SendProof).recordId)) this.seen.splice(at, 1);
    // A counted ambiguous cohort is not a uniquely identified later message.
    if (entries.length === 1) await this.closeOvertaken(entries[0] as SendEntry, proofs[0] as SendProof);
  }

  private async closeOvertaken(entry: SendEntry, proof: SendProof): Promise<void> {
    if (this.events.hasPending(this.insideEvent)) {
      this.deferredOvertaking.set(entry.sendId, { ...proof, ...this.source(proof) });
      if (this.deferredOvertaking.size > SEEN_LIMIT)
        this.deferredOvertaking.delete(this.deferredOvertaking.keys().next().value as string);
      return;
    }
    // A proof heard before its mirrored words may still be the older send's own receipt.
    if (
      this.seen.length >= SEEN_LIMIT ||
      (this.proofGapUntil !== null && this.deps.clock.nowMs() < epochMs(this.proofGapUntil)) ||
      this.seen.some(
        candidate =>
          candidate.words === undefined &&
          !this.keys.has(candidate.key) &&
          !this.records.has(candidate.recordId) &&
          this.deps.clock.nowMs() - candidate.receivedAt < this.deps.proofWindowMs,
      )
    )
      return;
    const last = lastAttempt(entry) as StoredAttempt;
    const source = this.source(proof);
    if (
      last.channel !== 'typed' ||
      last.orderedTyped !== true ||
      source === undefined ||
      source.processId !== last.processId
    )
      return;
    const closed = (await this.deps.store.pending()).filter(older => {
      const attempt = lastAttempt(older);
      return (
        older.words !== undefined &&
        attempt?.channel === 'typed' &&
        attempt.sourceDrained !== true &&
        !this.negativeBlocked(attempt) &&
        attempt?.processId === source.processId &&
        attempt.ackedOrder !== undefined &&
        attempt.ackedOrder < (last.handedOrder ?? 0)
      );
    });
    await this.closeCandidates(
      closed,
      source.processId,
      source.position,
      'a later typed message was seen in the same transcript',
    );
  }

  private withReason(entry: SendEntry, reason: string): SendEntry {
    return {
      ...entry,
      attempts: entry.attempts.map((attempt, at) =>
        at === entry.attempts.length - 1 ? { ...attempt, reason } : attempt,
      ),
    };
  }

  private source(proof: BufferedProof): { readonly processId: string; readonly position: number } | undefined {
    return proof.processId !== undefined && proof.position !== undefined
      ? { processId: proof.processId, position: proof.position }
      : this.deps.texts.sourceOf?.(proof.recordId);
  }

  private async closeCandidates(
    entries: readonly SendEntry[],
    processId: string,
    position: number,
    reason: string,
  ): Promise<void> {
    await this.flushSourceGap();
    const closed: SendEntry[] = [];
    for (const listed of entries) {
      const entry = await this.deps.store.get(listed.sendId);
      if (entry === undefined || this.negativeBlocked(lastAttempt(entry))) continue;
      const last = lastAttempt(entry) as StoredAttempt;
      const sourceClosedAfter =
        Number.isFinite(position) && last.processId === processId
          ? Math.min(last.sourceClosedAfter ?? position, position)
          : last.sourceClosedAfter;
      if (last.phase === 'unconfirmed' && last.reason === reason && sourceClosedAfter === last.sourceClosedAfter)
        continue;
      const marked = {
        ...entry,
        attempts: entry.attempts.map(attempt =>
          attempt === last
            ? { ...attempt, ...(sourceClosedAfter === undefined ? {} : { sourceClosedAfter }) }
            : attempt,
        ),
      };
      if (last.phase === 'unconfirmed') {
        closed.push(this.withReason(marked, reason));
        continue;
      }
      const result = moveAttempt(marked, last.n, 'unconfirmed', this.now(), { reason });
      if (!result.ok) throw new Error(result.error);
      closed.push(result.value);
    }
    if (closed.length > 0) {
      await this.putMetadata(closed);
      this.dirty = true;
    }
    for (const entry of closed) {
      this.awaited.delete(entry.sendId);
      this.cancel(entry.sendId);
    }
  }

  private async expire(sendId: string, n: number): Promise<void> {
    await this.run(async () => {
      const entry = await this.deps.store.get(sendId);
      const last = entry === undefined ? undefined : lastAttempt(entry);
      if (entry === undefined || last?.n !== n || last.phase !== 'acked') return;
      await this.move(entry, n, 'unconfirmed', { reason: NO_PROOF });
    }, true);
  }

  private recheckOvertaken(): Promise<void> {
    if (this.deferredOvertaking.size === 0) return Promise.resolve();
    return this.run(async () => {
      for (const [sendId, proof] of [...this.deferredOvertaking]) {
        const entry = await this.deps.store.get(sendId);
        if (entry !== undefined) await this.closeOvertaken(entry, proof);
        if (!this.events.hasPending(false)) this.deferredOvertaking.delete(sendId);
      }
    });
  }

  // ---- bookkeeping -----------------------------------------------------------------------------------------------

  /** Only unresolved partial cohorts need disk proofs. A new proof appends a delta, never the whole buffer. */
  private async syncProofs(): Promise<void> {
    const pending = await this.deps.store.pending();
    const handed = pending.some(entry => lastAttempt(entry)?.phase === 'handed');
    for (let at = this.seen.length - 1; at >= 0; at -= 1) {
      const proof = this.seen[at] as CachedProof;
      const stale = proof.words === undefined && this.deps.clock.nowMs() - proof.receivedAt >= this.deps.proofWindowMs;
      if (
        stale ||
        this.records.has(proof.recordId) ||
        (!handed && !this.relevant(proof, pending) && !this.awaitsText(proof, pending))
      )
        this.seen.splice(at, 1);
    }
    const wanted = new Map<string, BufferedProof>();
    for (const proof of this.seen) {
      if (!this.awaitsText(proof, pending)) continue;
      const { receivedAt: _receivedAt, ...persistable } = proof;
      wanted.set(proof.recordId, persistable);
    }
    if (this.wordsUntrusted === null) {
      for (const members of cohortsOf(pending)) {
        if (members.length < 2) continue;
        for (const member of members) for (const proof of this.wordProofs(member)) wanted.set(proof.recordId, proof);
      }
    }
    const add = [...wanted.values()].filter(
      proof => JSON.stringify(proof) !== JSON.stringify(this.persistedProofs.get(proof.recordId)),
    );
    const remove = [...this.persistedProofs.keys()].filter(recordId => !wanted.has(recordId));
    if (add.length > 0 || remove.length > 0) {
      await this.deps.store.updateProofs(add, remove);
      for (const recordId of remove) this.persistedProofs.delete(recordId);
      for (const proof of add) this.persistedProofs.set(proof.recordId, proof);
    }
    this.dirty = false;
  }

  private run<T>(work: () => Promise<T>, event = false): Promise<T> {
    return this.deps.serial.runExclusive(async () => {
      if (!this.restored) {
        const snapshot = await this.deps.store.snapshot();
        this.wordsUntrusted = snapshot.wordsUntrusted;
        this.wordBarrier = snapshot.wordBarrier ?? null;
        this.proofGapUntil = snapshot.proofGapUntil ?? null;
        this.sourceGapThrough = snapshot.sourceGapThrough ?? 0;
        for (const recordId of snapshot.consumedRecords ?? []) this.noteRecord(recordId);
        let replaySequence = this.sourceGapThrough;
        for (const entry of snapshot.entries) {
          for (const recordId of entry.discardedRecords ?? []) this.noteRecord(recordId);
          for (const attempt of entry.attempts) {
            replaySequence = Math.max(replaySequence, attempt.handedOrder ?? 0, attempt.ackedOrder ?? 0);
            // Retry replay must not replace the owner reserved before a later shared-key write failed.
            if (
              attempt.key !== undefined &&
              attempt.reason !== SHARED_TURN &&
              (this.sequenceBase === undefined || !this.keys.has(attempt.key))
            )
              this.note(attempt.key, entry.sendId);
            if (attempt.phase === 'proven' && attempt.recordId !== undefined) this.noteRecord(attempt.recordId);
          }
        }
        if (this.sequenceBase === undefined) {
          this.sequenceBase = snapshot.proofs.reduce(
            (order, proof) => Math.max(order, proof.seenOrder ?? 0),
            replaySequence,
          );
          this.sequence += this.sequenceBase;
        } else {
          this.sequence = Math.max(this.sequence, replaySequence);
        }
        for (const proof of snapshot.proofs) {
          this.persistedProofs.set(proof.recordId, proof);
          await this.cache(proof, true);
        }
        this.dirty = snapshot.proofs.length > 0;
        this.restored = true;
        await this.armHandedFromDisk();
      }
      this.insideEvent = event;
      try {
        await this.flushSourceGap();
        const result = await work();
        await this.drainProofs();
        await this.finishDrained();
        if (this.dirty) await this.syncProofs();
        return result;
      } catch (error) {
        // An append may have committed before compaction failed. Replay its consumed facts before another assignment.
        this.restored = false;
        throw error;
      } finally {
        this.insideEvent = false;
      }
    });
  }

  private noteRecord(recordId: string): void {
    this.dirty = true;
    this.records.add(recordId);
    if (this.records.size > KEYS_LIMIT) this.records.delete(this.records.values().next().value as string);
  }

  private remember(entry: SendEntry, attempt: StoredAttempt): void {
    if (attempt.key !== undefined) this.note(attempt.key, entry.sendId);
    this.awaited.set(entry.sendId, attempt.key);
  }

  private note(key: string, sendId: string): void {
    this.keys.set(key, sendId);
    if (this.keys.size > KEYS_LIMIT) this.keys.delete(this.keys.keys().next().value as string);
  }

  private arm(sendId: string, n: number, afterMs: number): void {
    this.cancel(sendId);
    this.timers.set(
      sendId,
      this.deps.clock.after(milliseconds(afterMs), () => this.events.enqueue(() => this.expire(sendId, n))),
    );
  }

  private cancel(sendId: string): void {
    this.timers.get(sendId)?.();
    this.timers.delete(sendId);
  }

  private now(): ReturnType<typeof instantFromEpochMs> {
    return instantFromEpochMs(this.deps.clock.nowMs());
  }

  /** One legal move, written to disk. A move the rules refuse is a bug in this file, so it throws. */
  private async move(entry: SendEntry, n: number, to: StoredAttempt['phase'], move: Move = {}): Promise<SendEntry> {
    const moved = moveAttempt(entry, n, to, this.now(), move);
    if (!moved.ok) throw new Error(moved.error);
    const value =
      this.nativeReservation(entry) && to !== 'proven' && to !== 'refused' && move.words !== null
        ? {
            ...moved.value,
            words: entry.words,
            ...(entry.text === undefined ? {} : { text: entry.text }),
            ...(entry.matchWords === undefined ? {} : { matchWords: entry.matchWords }),
          }
        : moved.value;
    await this.deps.store.put(value);
    this.dirty = true;
    if (to !== 'handed') this.cancelHanded(entry.sendId);
    if (to === 'unconfirmed') {
      this.awaited.delete(entry.sendId);
      this.cancel(entry.sendId);
    }
    return value;
  }

  /** Learning a native key does not yet identify its canonical record. Keep its compatibility reservation until proof. */
  private nativeReservation(entry: SendEntry): entry is SendEntry & { readonly words: string } {
    const channel = lastAttempt(entry)?.channel;
    return (
      this.deps.nativeKeysOnly === true && entry.words !== undefined && channel !== undefined && channel !== 'typed'
    );
  }
}

const statusOf = (entry: SendEntry): SendStatus => ({
  sendId: entry.sendId,
  state: stateOf(entry),
  attempts: entry.attempts,
});

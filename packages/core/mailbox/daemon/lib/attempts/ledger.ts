import type { AttemptSettled, ChannelKind, SendPort, SendProof } from '@ferretry/core-ferrets/contract';
import type { Cancel, Clock } from '@ferretry/kernel/contract';
import { epochMs, instantFromEpochMs, milliseconds } from '@ferretry/std';
import type { SerialExecutor } from '../../../contract/serial-ports.ts';
import {
  type Move,
  type SendEntry,
  type SendState,
  type StoredAttempt,
  lastAttempt,
  moveAttempt,
  newEntry,
  nextChannel,
  startAttempt,
  stateOf,
} from './rules.ts';

/** The durable side of the ledger: whole entries, replaced in one write. A `put` resolves only once it is on disk. */
export interface AttemptStore {
  put(entry: SendEntry): Promise<void>;
  get(sendId: string): Promise<SendEntry | undefined>;
  /** Every send that is not finished, for the restart. */
  pending(): Promise<readonly SendEntry[]>;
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
interface RecordTexts {
  textOf(recordId: string): string | undefined;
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
  /** Told of a result or proof the ledger cannot place. Never an error and never a reason to send again. */
  readonly onAnomaly?: (note: string) => void;
}

export interface SendRequest {
  readonly sendId: string;
  readonly text: string;
  readonly order: readonly ChannelKind[];
}

export interface SendStatus {
  readonly sendId: string;
  readonly state: SendState;
  readonly attempts: readonly StoredAttempt[];
}

/** What an acked send is waiting to be shown as. A typed attempt has no id yet: the words of the record link it. */
interface Awaited {
  readonly key?: string;
  readonly typedText?: string;
}

const SEEN_LIMIT = 256;
const KEYS_LIMIT = 1024;
const SHARED_TURN = 'the harness put this send in a turn that already carries another, and it shows one proof per turn';
const NO_PROOF = 'the harness did not show the message in time';
const COULD_NOT_TELL = 'could not tell whether the message left';
const PROVEN_ABSENT = 'proven absent';

/**
 * The attempt ledger for ONE ferret (FT-13): hands each send to the ferret's tail one attempt at a time over the Send
 * port and keeps S-1…S-8. A send reaches a second channel only when the first provably did not take it (S-4, S-6);
 * every other doubt ends as `unconfirmed` and the person decides (S-5). All work on one send runs under its serial key.
 *
 * The proof key is the id the harness carries: a channel send's wrapper `send_id`, a Codex turn id, and for a TYPED send
 * the Claude user-message uuid, which the ledger links by the words of the record the proof names.
 */
export class AttemptLedger {
  private readonly timers = new Map<string, Cancel>();
  /** Proofs that came before the ack that makes them matchable, oldest first. */
  private readonly seen: SendProof[] = [];
  /** Acked sends waiting for the harness to show them, oldest first. */
  private readonly awaited = new Map<string, Awaited>();
  /** Every proof key an attempt has carried lately, so a second send in one Codex turn is known (S-5). */
  private readonly keys = new Map<string, string>();
  private readonly unsubscribe: readonly (() => void)[];

  constructor(private readonly deps: AttemptLedgerDeps) {
    this.unsubscribe = [
      deps.port.onSettled(settled => void this.settled(settled)),
      deps.port.onProof(proof => void this.proof(proof)),
    ];
  }

  /** Stops listening and cancels every proof timer. An unfinished send stays on disk for the next start. */
  dispose(): void {
    for (const stop of this.unsubscribe) stop();
    for (const cancel of this.timers.values()) cancel();
    this.timers.clear();
  }

  /** Makes a send, or says where an earlier one with the same id stands: the same id is never a second message. */
  send(request: SendRequest): Promise<SendStatus> {
    return this.deps.serial.run(request.sendId, async () => {
      if ((await this.deps.store.get(request.sendId)) === undefined)
        await this.begin(newEntry(request.sendId, request.text, request.order));
      return statusOf((await this.deps.store.get(request.sendId)) as SendEntry);
    });
  }

  async status(sendId: string): Promise<SendStatus | undefined> {
    const entry = await this.deps.store.get(sendId);
    return entry === undefined ? undefined : statusOf(entry);
  }

  /** Hands over every send held while the gate was closed. Call it when the gate opens. */
  async release(): Promise<void> {
    await this.eachPending(async entry => {
      if (lastAttempt(entry)?.phase === 'prepared') await this.hand(entry);
    });
  }

  /** After a restart: carries every unfinished send on from what is on disk, never from a guess (S-2, S-6). */
  async recover(): Promise<void> {
    await this.eachPending(entry => this.resume(entry));
  }

  private async eachPending(work: (entry: SendEntry) => Promise<unknown>): Promise<void> {
    for (const listed of await this.deps.store.pending())
      await this.deps.serial.run(listed.sendId, async () => {
        const entry = await this.deps.store.get(listed.sendId);
        if (entry !== undefined) await work(entry);
      });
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
    if (found.kind === 'found' && found.proof !== undefined) return this.prove(entry, found.proof.key);
    const left = epochMs(last.at) + this.deps.proofWindowMs - this.deps.clock.nowMs();
    if (left <= 0) await this.move(entry, last.n, 'unconfirmed', { reason: NO_PROOF });
    else this.arm(entry.sendId, last.n, left);
  }

  // ---- handing over ----------------------------------------------------------------------------------------------

  private async begin(entry: SendEntry): Promise<SendEntry> {
    const started = startAttempt(entry, this.now());
    if (!started.ok) return entry;
    await this.deps.store.put(started.value); // S-2: prepared is on disk before any byte leaves.
    return this.hand(started.value);
  }

  private async hand(entry: SendEntry): Promise<SendEntry> {
    if (this.deps.gate?.open() === false) return entry;
    const n = (lastAttempt(entry) as StoredAttempt).n;
    // `handed` is on disk too, so a restart that finds it knows bytes MAY have left, and looks (S-6).
    const handed = await this.move(entry, n, 'handed');
    try {
      await this.deps.port.deliver({
        sendId: entry.sendId,
        attempt: lastAttempt(handed) as StoredAttempt,
        text: entry.text ?? '',
      });
    } catch {
      await this.unknown(await this.move(handed, n, 'unknown'));
    }
    return handed;
  }

  // ---- what the tail says ----------------------------------------------------------------------------------------

  private settled(settled: AttemptSettled): Promise<void> {
    return this.deps.serial.run(settled.sendId, async () => {
      const entry = await this.deps.store.get(settled.sendId);
      const last = entry === undefined ? undefined : lastAttempt(entry);
      if (entry === undefined || last === undefined || last.n !== settled.n || last.phase !== 'handed') {
        this.deps.onAnomaly?.(`an answer for ${settled.sendId} attempt ${settled.n} was not for a handed attempt`);
        return;
      }
      const { result } = settled;
      if (result.result === 'acked') await this.acked(entry, result.key);
      else if (result.result === 'refused')
        await this.refused(await this.move(entry, last.n, 'refused', { reason: result.reason }));
      else await this.unknown(await this.move(entry, last.n, 'unknown', { reason: result.reason }));
    });
  }

  /** S-4: the next channel, same send. When none is left the send is refused and nothing is kept of its words. */
  private async refused(entry: SendEntry): Promise<void> {
    if (nextChannel(entry) !== undefined) await this.begin(entry);
  }

  /** S-6: look for evidence, never guess. Found: it was taken. Proven absent: the next channel. Else: unconfirmed. */
  private async unknown(entry: SendEntry): Promise<void> {
    const last = lastAttempt(entry) as StoredAttempt;
    const found = await this.look(entry, last);
    if (found.kind === 'absent')
      await this.refused(await this.move(entry, last.n, 'refused', { reason: PROVEN_ABSENT }));
    else if (found.kind === 'unknown') await this.move(entry, last.n, 'unconfirmed', { reason: COULD_NOT_TELL });
    else await this.acked(entry, found.key ?? found.proof?.key, found.proof);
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
    const sharer = key === undefined ? undefined : this.keys.get(key);
    const moved = await this.move(entry, n, 'acked', key === undefined ? {} : { key });
    if (sharer !== undefined && sharer !== entry.sendId) {
      // One proof per turn: this send can never be proven, so the person decides now, not after the window.
      this.deps.onAnomaly?.(`${entry.sendId} shares a turn key with ${sharer}`);
      await this.move(moved, n, 'unconfirmed', { reason: SHARED_TURN });
      return;
    }
    this.remember(moved, lastAttempt(moved) as StoredAttempt);
    const shown = proof ?? this.seen.find(candidate => this.owns(entry.sendId, candidate));
    if (shown !== undefined) await this.prove(moved, shown.key);
    else this.arm(entry.sendId, n, this.deps.proofWindowMs);
  }

  // ---- what the harness shows ------------------------------------------------------------------------------------

  private proof(proof: SendProof): Promise<void> {
    const owner = [...this.awaited.keys()].find(sendId => this.owns(sendId, proof));
    if (owner === undefined) {
      this.seen.push(proof);
      if (this.seen.length > SEEN_LIMIT) this.seen.shift();
      return Promise.resolve();
    }
    return this.deps.serial.run(owner, async () => {
      const entry = await this.deps.store.get(owner);
      if (entry !== undefined && lastAttempt(entry)?.phase === 'acked') await this.prove(entry, proof.key);
    });
  }

  /** Whether this proof is the harness showing that acked send: by the id it carries, or for typed by its words. */
  private owns(sendId: string, proof: SendProof): boolean {
    const waiting = this.awaited.get(sendId);
    if (waiting === undefined) return false;
    if (waiting.key !== undefined) return waiting.key === proof.key;
    const text = this.deps.texts.textOf(proof.recordId);
    return waiting.typedText !== undefined && text !== undefined && text.trim() === waiting.typedText;
  }

  private async prove(entry: SendEntry, key: string): Promise<void> {
    const n = (lastAttempt(entry) as StoredAttempt).n;
    this.cancel(entry.sendId);
    this.awaited.delete(entry.sendId);
    this.note(key, entry.sendId);
    const at = this.seen.findIndex(candidate => candidate.key === key);
    if (at >= 0) this.seen.splice(at, 1);
    await this.move(entry, n, 'proven', { key });
  }

  private async expire(sendId: string, n: number): Promise<void> {
    await this.deps.serial.run(sendId, async () => {
      const entry = await this.deps.store.get(sendId);
      const last = entry === undefined ? undefined : lastAttempt(entry);
      if (entry === undefined || last?.n !== n || last.phase !== 'acked') return;
      this.awaited.delete(sendId);
      await this.move(entry, n, 'unconfirmed', { reason: NO_PROOF });
    });
  }

  // ---- bookkeeping -----------------------------------------------------------------------------------------------

  private remember(entry: SendEntry, attempt: StoredAttempt): void {
    if (attempt.key !== undefined) this.note(attempt.key, entry.sendId);
    this.awaited.set(entry.sendId, {
      ...(attempt.key === undefined ? {} : { key: attempt.key }),
      ...(attempt.key === undefined && attempt.channel === 'typed' && entry.text !== undefined
        ? { typedText: entry.text.trim() }
        : {}),
    });
  }

  private note(key: string, sendId: string): void {
    this.keys.set(key, sendId);
    if (this.keys.size > KEYS_LIMIT) this.keys.delete(this.keys.keys().next().value as string);
  }

  private arm(sendId: string, n: number, afterMs: number): void {
    this.cancel(sendId);
    this.timers.set(
      sendId,
      this.deps.clock.after(milliseconds(afterMs), () => void this.expire(sendId, n)),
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
    await this.deps.store.put(moved.value);
    return moved.value;
  }
}

const statusOf = (entry: SendEntry): SendStatus => ({
  sendId: entry.sendId,
  state: stateOf(entry),
  attempts: entry.attempts,
});

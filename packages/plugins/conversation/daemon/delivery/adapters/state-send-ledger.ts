import { MAX_STATE_TAIL_BYTES, type StatePort } from '@ferretry/kernel/contract';
import { SENDS_STATE } from '../../../contract/index.ts';
import { deepFreezeJson, type JsonValue } from '../../seams/json.ts';
import type { ClockPort } from '../../seams/ports.ts';
import type { SessionId } from '../../seams/ferret-id.ts';
import type { SendRecord } from '../../seams/ledger-types.ts';
import type { SendLedger, SendLedgerTail, SendSettlement } from '@ferretry/core-mailbox/contract';
import { boundedLine } from './bounded-line.ts';

/**
 * The durable send ledger, as an append-only log in the ferret's own state file.
 *
 * APPEND-ONLY, LAST-WRITE-WINS. A send is accepted before anything is typed, so the file must survive a daemon that
 * dies mid-keystroke. A revision or a withdrawal writes a NEW line for the same `sendId` and the last one wins, so the
 * history of a send stays legible to a human reading the file after the fact.
 *
 * READ-MODIFY-WRITE IS ONE TRANSACTION, serialized per ferret HERE: the send service writes under its ferret lock, but
 * the tracker writes under its own, and a tracker write that read a record before the service counted an Enter used to
 * append after it and put the count back (B144). Every accept, revise, withdraw and settle reads the latest record and
 * appends its successor with no other write to that ferret between. It is a leaf lock: nothing is awaited under it but
 * the state file.
 */
export class StateSendLedger implements SendLedger {
  /** One read-modify-append per ferret at a time: the tail of each ferret's chain of writes. */
  private readonly writing = new Map<SessionId, Promise<unknown>>();

  constructor(
    private readonly state: StatePort,
    private readonly clock: ClockPort,
    /** Told after each stored line, so an open page reads the send again at once. It is a wake-up: the ledger is the truth. */
    private readonly onStored?: (id: SessionId, sendId: string) => void,
  ) {}

  async accept(id: SessionId, record: SendRecord): Promise<{ record: SendRecord; created: boolean }> {
    return await this.transaction(id, async () => {
      const existing = (await this.all(id)).get(record.sendId);
      if (existing !== undefined && existing.fate !== 'withdrawn') return { record: existing, created: false };
      const complete = { ...record, messageComplete: true as const };
      await this.append(id, complete);
      return { record: complete, created: true };
    });
  }

  async revise(
    id: SessionId,
    sendId: string,
    patch: Partial<Pick<SendRecord, 'path' | 'matchText' | 'payloadFile' | 'held' | 'turn'>>,
  ): Promise<SendRecord | undefined> {
    return await this.transaction(id, async () => {
      const current = (await this.all(id)).get(sendId);
      if (current === undefined || current.fate !== 'accepted') return undefined;
      const next: SendRecord = { ...current, ...patch };
      await this.append(id, next);
      return next;
    });
  }

  async withdraw(id: SessionId, sendId: string, reason: string): Promise<SendRecord | undefined> {
    return await this.transaction(id, async () => {
      const current = (await this.all(id)).get(sendId);
      if (current === undefined || current.fate !== 'accepted') return undefined;
      const next: SendRecord = { ...current, fate: 'withdrawn' };
      await this.append(id, next, reason);
      return next;
    });
  }

  async list(id: SessionId): Promise<readonly SendRecord[]> {
    return [...(await this.all(id)).values()];
  }

  /**
   * The end of the log: the latest line of each send that has one in the last `maxBytes` (a line the window cuts is
   * dropped), and the log's size, so a page of the newest sends reads about a megabyte of a 70 MB file. A window as wide as
   * the whole file reads all of it, as `list` does.
   */
  async recent(id: SessionId, maxBytes: number): Promise<SendLedgerTail> {
    const size = (await this.state.version(SENDS_STATE, id))?.size ?? 0;
    const wide = Math.min(Math.max(1, Math.ceil(maxBytes)), MAX_STATE_TAIL_BYTES);
    const { records: lines } = await this.state.tail<unknown>(SENDS_STATE, { maxBytes: wide, name: id });
    const latest = new Map<string, SendRecord>();
    for (const line of lines) {
      const record = parseRecord(line);
      if (record !== undefined) latest.set(record.sendId, frozen(record));
    }
    return { records: [...latest.values()], size };
  }

  async settle(
    id: SessionId,
    sendId: string,
    patch: SendSettlement,
    expected?: Pick<SendRecord, 'attempt' | 'attemptAt'>,
  ): Promise<SendRecord | undefined> {
    return await this.transaction(id, async () => {
      const current = (await this.all(id)).get(sendId);
      if (current === undefined) return undefined;
      if (expected && (current.attempt !== expected.attempt || current.attemptAt !== expected.attemptAt))
        return current;
      if (current.fate === 'withdrawn') return undefined;
      if ('owner' in patch && patch.owner !== current.owner && !(current.owner === 'tail' && patch.owner === 'mailbox'))
        return undefined;
      if (current.fate === 'cancelled' && patch.fate !== 'delivered') return undefined;
      const merged: Record<string, unknown> = { ...current, ...patch };
      for (const [key, value] of Object.entries(patch)) if (value === undefined) delete merged[key];
      if ('evidenceAliases' in patch) {
        const aliases = [...new Set([...(current.evidenceAliases ?? []), ...(patch.evidenceAliases ?? [])])];
        const unchanged =
          aliases.length === (current.evidenceAliases?.length ?? 0) &&
          aliases.every((key, at) => key === current.evidenceAliases?.[at]);
        if (Object.keys(patch).length === 1 && unchanged) return current;
        if (aliases.length > 0 || current.evidenceAliases !== undefined) merged.evidenceAliases = aliases;
      }
      const next = merged as unknown as SendRecord;
      await this.append(id, next);
      return next;
    });
  }

  /** The latest line for each send, oldest acceptance first. */
  async all(id: SessionId): Promise<Map<string, SendRecord>> {
    const records = new Map<string, SendRecord>();
    for await (const line of this.state.lines<unknown>(SENDS_STATE, id)) {
      const record = parseRecord(line);
      if (record !== undefined) records.set(record.sendId, frozen(record));
    }
    return records;
  }

  private async transaction<T>(id: SessionId, work: () => Promise<T>): Promise<T> {
    const previous = this.writing.get(id) ?? Promise.resolve();
    const result = previous.catch(() => undefined).then(work);
    this.writing.set(id, result);
    try {
      return await result;
    } finally {
      if (this.writing.get(id) === result) this.writing.delete(id);
    }
  }

  private async append(id: SessionId, record: SendRecord, reason?: string): Promise<void> {
    // A message over the record cap is kept in the row as a preview: the turn document or the payload file the row names holds it whole.
    const line = { ...record, at: this.clock.now(), ...(reason === undefined ? {} : { reason }) };
    const stored = boundedLine(line, ['message', 'matchText']);
    if (stored.message !== line.message) delete stored.messageComplete;
    await this.state.append<unknown>(SENDS_STATE, stored, id);
    this.onStored?.(id, record.sendId);
  }
}

const frozen = (record: SendRecord): SendRecord =>
  deepFreezeJson(record as unknown as JsonValue) as unknown as SendRecord;

function parseRecord(value: unknown): SendRecord | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const record = value as Partial<SendRecord>;
  if (Array.isArray(value)) return undefined;
  // The three fields nothing downstream can work without. A line missing any of them is not a send this daemon wrote.
  return typeof record.sendId === 'string' && typeof record.path === 'string' && typeof record.fate === 'string'
    ? (record as SendRecord)
    : undefined;
}

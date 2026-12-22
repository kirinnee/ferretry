import type { SendLedger, LedgerRecord as SendRecord, SerialExecutor, SessionId } from '../../../contract/index.ts';
import type { AttemptStore } from './ledger.ts';
import { lastAttempt } from './rules.ts';

const open = (row: SendRecord): boolean => row.fate === 'accepted' || row.fate === 'queued';

/** The ledger lists oldest acceptances first. Ordinary Mailbox acceptance may leave its owner implicit. */
export function olderMailboxSend(rows: readonly SendRecord[], sendId?: string): boolean {
  const at = sendId === undefined ? rows.length : rows.findIndex(row => row.sendId === sendId);
  return rows.slice(0, Math.max(0, at)).some(row => row.owner !== 'tail' && open(row));
}

/** Ownership and the handed write share this lane. Transport work runs outside it. */
export class SendOwnership {
  constructor(
    private readonly deps: {
      readonly ferret: SessionId;
      readonly ledger: SendLedger;
      readonly attempts: AttemptStore;
      readonly serial: SerialExecutor;
      readonly local: () => boolean | Promise<boolean>;
      readonly dispatchMailbox: (row: SendRecord) => Promise<void>;
      readonly wakeMailbox: (row: SendRecord) => void;
      readonly yieldToLoop: () => Promise<void>;
    },
  ) {}

  async accept(row: SendRecord, wantsTail: boolean): Promise<{ record: SendRecord; created: boolean }> {
    return await this.deps.serial.runExclusive(async () => {
      const rows = await this.deps.ledger.list(this.deps.ferret);
      const prior = rows.find(item => item.sendId === row.sendId);
      const tail =
        wantsTail &&
        (prior === undefined || prior.owner === 'tail') &&
        (!olderMailboxSend(rows) || !(await this.deps.local()));
      const owner = tail ? 'tail' : 'mailbox';
      return await this.deps.ledger.accept(this.deps.ferret, {
        ...row,
        owner,
        ...(wantsTail && owner === 'mailbox' ? { untyped: true } : {}),
      });
    });
  }

  /** Called INSIDE the same lane as the attempt's handed write; never nests that lane. */
  async beforeHand(sendId: string): Promise<boolean> {
    const rows = await this.deps.ledger.list(this.deps.ferret);
    const row = rows.find(item => item.sendId === sendId);
    if (row?.owner !== 'tail' || !open(row)) return false;
    const attempt = lastAttempt((await this.deps.attempts.get(sendId)) ?? { sendId, order: [], attempts: [] });
    if (attempt?.phase !== 'prepared') return false;
    for (const older of rows.slice(
      0,
      rows.findIndex(item => item.sendId === sendId),
    )) {
      if (older.owner !== 'tail' || !open(older)) continue;
      const entry = await this.deps.attempts.get(older.sendId);
      if (entry === undefined || lastAttempt(entry)?.phase === 'prepared') return false;
    }
    if (!olderMailboxSend(rows, sendId)) return true;
    if (await this.olderHanded(rows, sendId)) return false;
    if (await this.deps.local()) {
      const moved = await this.transfer(row);
      if (moved !== undefined) this.deps.wakeMailbox(moved);
    }
    return false;
  }

  /** Host-down fallback, or recovery with R. Each row goes out before the next row moves. No batch log operation. */
  async movePrepared(all: boolean): Promise<number> {
    if (!(await this.deps.local())) return 0;
    const ids = (await this.deps.ledger.list(this.deps.ferret)).map(row => row.sendId);
    let moved = 0;
    for (const sendId of ids) {
      const row = await this.deps.serial.runExclusive(async () => {
        if (!(await this.deps.local())) return undefined;
        const rows = await this.deps.ledger.list(this.deps.ferret);
        const current = rows.find(row => row.sendId === sendId);
        if (current?.owner !== 'tail' || !open(current)) return undefined;
        const entry = await this.deps.attempts.get(sendId);
        if (entry === undefined || lastAttempt(entry)?.phase !== 'prepared') return undefined;
        if (!all && !olderMailboxSend(rows, sendId)) return undefined;
        if (await this.olderHanded(rows, sendId)) return undefined;
        return await this.transfer(current);
      });
      if (row === undefined) continue;
      moved += 1;
      await this.deps.dispatchMailbox(row);
      await this.deps.yieldToLoop();
    }
    return moved;
  }

  /** A native refusal or a ready-to-busy race never waits for turn end when no byte was started. */
  async returnRefused(sendId: string): Promise<boolean> {
    const row = await this.deps.serial.runExclusive(async () => {
      if (!(await this.deps.local())) return undefined;
      const rows = await this.deps.ledger.list(this.deps.ferret);
      const current = rows.find(row => row.sendId === sendId);
      if (current?.owner !== 'tail' || !open(current)) return undefined;
      const entry = await this.deps.attempts.get(sendId);
      const attempt = entry === undefined ? undefined : lastAttempt(entry);
      if (attempt?.phase !== 'refused' || (await this.olderHanded(rows, sendId))) return undefined;
      return await this.transfer(current);
    });
    if (row === undefined) return false;
    await this.deps.dispatchMailbox(row);
    return true;
  }

  /** Only the owner of a successfully checked, durable store may treat a missing entry as never handed. */
  async returnMissing(sendId: string): Promise<boolean> {
    const row = await this.deps.serial.runExclusive(async () => {
      if (!(await this.deps.local())) return undefined;
      const rows = await this.deps.ledger.list(this.deps.ferret);
      const current = rows.find(row => row.sendId === sendId);
      if (current?.owner !== 'tail' || !open(current)) return undefined;
      if ((await this.deps.attempts.get(sendId)) !== undefined || (await this.olderHanded(rows, sendId)))
        return undefined;
      return await this.transfer(current);
    });
    if (row === undefined) return false;
    await this.deps.dispatchMailbox(row);
    return true;
  }

  private async transfer(row: SendRecord): Promise<SendRecord | undefined> {
    return await this.deps.ledger.settle(this.deps.ferret, row.sendId, { owner: 'mailbox', untyped: true });
  }

  private async olderHanded(rows: readonly SendRecord[], sendId: string): Promise<boolean> {
    for (const candidate of rows.slice(
      0,
      rows.findIndex(row => row.sendId === sendId),
    )) {
      const held = await this.deps.attempts.get(candidate.sendId);
      if (candidate.owner === 'tail' && held !== undefined && lastAttempt(held)?.phase === 'handed') return true;
    }
    return false;
  }
}

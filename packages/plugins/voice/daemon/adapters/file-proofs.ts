import { type MemoDocument, type MemoRow, VerifiedMemo } from '../lib/native/memo.ts';
import type { BulkPort } from './voice-host-client.ts';

/** Where the memo is kept between runs. */
export interface MemoStorePort {
  /** The rows saved; an unreadable or missing memo is an empty one. */
  read(): Promise<readonly MemoRow[]>;
  write(document: MemoDocument): Promise<void>;
}

/** What this adapter needs of the machine besides the bulk lane and the memo's file. */
export interface FileProofsParts {
  readonly bulk: Pick<BulkPort, 'hash'>;
  readonly store: MemoStorePort;
  /**
   * The file's identity (device, inode, size, mtime, ctime) as the state port reports it, ONLY when it is settled: a change time so
   * fresh that a later write could share it is no identity at all, and the file is then simply hashed again. \`undefined\` too
   * for a file that is not there.
   */
  readonly identity: (name: string) => Promise<string | undefined>;
  readonly nowMs: () => number;
  /** Waits (a fresh file needs a moment before its identity can be trusted). */
  readonly sleep: (ms: number) => Promise<void>;
}

/** How long a file the bulk lane just wrote is waited for before its identity is read as settled. */
export const SETTLE_WAIT_MS = 30;

/**
 * WHETHER A FILE ON DISK IS THE PINNED ONE, answered without hashing it again when it can be. This is the daemon's half of
 * hash-then-load: the hash itself is read, 64 KiB at a time, by the voice host's bulk lane (never here, never whole), and what
 * the daemon keeps is {@link VerifiedMemo}: a row per file, trusted only while the file's identity (device, inode, size, mtime,
 * ctime) and the pin are exactly what they were when it was hashed, and written to \`state/voice/verified.json\` so a restart
 * does not hash 700 MB again.
 *
 * \`verify\` is asked before EVERY load. A file whose identity has moved is hashed again, so a file replaced after it was proved
 * is never loaded on the strength of an old row; one that does not hash to its pin has its row dropped and is reported bad. A
 * file whose identity moved WHILE it was hashed is not remembered either.
 */
export class FileProofs {
  private memo: Promise<VerifiedMemo> | undefined;
  private saving: Promise<void> = Promise.resolve();

  constructor(private readonly parts: FileProofsParts) {}

  /** Whether \`name\` (under the models folder \`root\`) is exactly the pin. */
  async verify(root: string, name: string, pin: { readonly bytes: number; readonly sha256: string }): Promise<boolean> {
    const memo = await this.load();
    const before = await this.parts.identity(name);
    if (before !== undefined && memo.has(name, before, pin.sha256)) return true;
    const answer = await this.parts.bulk.hash({ dir: root, name, bytes: pin.bytes, sha256: pin.sha256 });
    if (!answer.matches) memo.forget(name);
    // Remembered only when the identity was settled before the read and is the same after it: nothing touched the file meanwhile.
    else if (before !== undefined && (await this.parts.identity(name)) === before)
      memo.record(name, before, pin.sha256);
    await this.save(memo);
    return answer.matches;
  }

  /** A file the bulk lane just wrote and proved against its pin: remembered under the identity it has once that can be trusted. */
  async proved(name: string, sha256: string): Promise<void> {
    const memo = await this.load();
    let identity = await this.parts.identity(name);
    if (identity === undefined) {
      await this.parts.sleep(SETTLE_WAIT_MS);
      identity = await this.parts.identity(name);
    }
    // A file touched in the moment between the two looks is not vouched for: the next load hashes it.
    if (identity === undefined) memo.forget(name);
    else memo.record(name, identity, sha256);
    await this.save(memo);
  }

  /** The file was removed or replaced by a write that was not proved: nothing is believed of it. */
  async forget(name: string): Promise<void> {
    const memo = await this.load();
    memo.forget(name);
    await this.save(memo);
  }

  private async load(): Promise<VerifiedMemo> {
    this.memo ??= this.parts.store.read().then(
      rows => new VerifiedMemo(rows, this.parts.nowMs),
      () => new VerifiedMemo([], this.parts.nowMs),
    );
    return await this.memo;
  }

  /** Saves a changed memo (writes are in order; one that fails costs only a hash at the next load). */
  private async save(memo: VerifiedMemo): Promise<void> {
    if (!memo.dirty) {
      await this.saving;
      return;
    }
    const document = memo.snapshot();
    this.saving = this.saving.then(
      () => this.parts.store.write(document),
      () => this.parts.store.write(document),
    );
    await this.saving.catch(() => undefined);
  }
}

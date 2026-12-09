import { createHash, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { type FileHandle, mkdir, open, opendir, rename, rm } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import {
  BULK_CHUNK_BYTES,
  type BulkFile,
  type BulkIdentity,
  type HostAnswer,
  isSafeName,
  MAX_BULK_FILE_BYTES,
  NOT_THE_PIN_SENTENCE,
} from '../lib/host/protocol.ts';

/**
 * THE BULK LANE'S WORK: hashing a file a piece at a time and writing a download piece by piece. It runs on a thread of its
 * own in the voice host (`bulk.worker.ts`), so neither costs the daemon's loop or a real-time call anything, and it reads
 * and writes 64 KiB at a time so no file is ever held whole.
 *
 * A failure here says what failed and never a path: the daemon turns it into a sentence for a person.
 */

export class BulkError extends Error {
  constructor(sentence: string) {
    super(sentence);
    this.name = 'BulkError';
  }
}

/** The file's full path, refused unless it stays under the folder the daemon named. */
export function pathOf(file: Pick<BulkFile, 'dir' | 'name'>): string {
  if (!isAbsolute(file.dir) || file.dir.includes('\0')) throw new BulkError('The speech files folder was not a path.');
  if (!isSafeName(file.name)) throw new BulkError('A speech file name was not one this machine keeps.');
  return join(file.dir, file.name);
}

/**
 * Opens a file for reading WITHOUT following a link: a symbolic link at the name is refused (ELOOP), never read through. And
 * WITHOUT BLOCKING: a read-only open of a FIFO waits for a writer that may never come, which would hang the lane on a name a
 * program of this user put there; with `O_NONBLOCK` it returns at once, the handle is not a regular file, and it is refused. A
 * regular file ignores the flag.
 */
export const NO_FOLLOW_READ = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | constants.O_NONBLOCK;

/**
 * Which file a handle IS: its device and inode, spelled exactly as the state port spells them in its etag (the inode through
 * `Number`, the device as a decimal string), so the daemon can say whether the file it hashed is the one the name holds.
 */
async function identityOfHandle(handle: FileHandle): Promise<BulkIdentity | undefined> {
  const info = await handle.stat({ bigint: true });
  if (!info.isFile()) return undefined;
  return { device: String(info.dev), inode: String(Number(info.ino)) };
}

function checkSize(bytes: number): void {
  if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > MAX_BULK_FILE_BYTES)
    throw new BulkError('A speech file was a size this machine does not keep.');
}

/**
 * Whether the file at `file` is exactly its pin: its size, then its SHA-256, read 64 KiB at a time. A file that is longer or
 * shorter than the pin is not read at all. The name is opened WITHOUT following a link and must be a regular file; the answer
 * carries the device and inode of the very handle that was hashed, so the daemon's verdict is about that file and not about
 * whatever a link or a swap puts at the name later. (Whether it moved while it was read is the daemon's to say: it compares the
 * file's state-port identity before and after, `file-proofs.ts`.)
 */
export async function hashFile(file: BulkFile): Promise<Extract<HostAnswer, { kind: 'bulk.hash' }>> {
  checkSize(file.bytes);
  let handle: FileHandle;
  try {
    handle = await open(pathOf(file), NO_FOLLOW_READ);
  } catch {
    return { kind: 'bulk.hash', matches: false };
  }
  try {
    const identity = await identityOfHandle(handle);
    if (identity === undefined || (await handle.stat()).size !== file.bytes)
      return { kind: 'bulk.hash', matches: false };
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(BULK_CHUNK_BYTES);
    let read = 0;
    while (read < file.bytes) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, file.bytes - read), read);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
      read += bytesRead;
    }
    const matches = read === file.bytes && hash.digest('hex') === file.sha256;
    return matches ? { kind: 'bulk.hash', matches, identity } : { kind: 'bulk.hash', matches };
  } finally {
    await handle.close();
  }
}

const SAVE_FAILED_SENTENCE = 'A speech file could not be saved on this machine.';

/** A part a put leaves while it writes: `<name>.part-<12 hex>`. */
const PART_NAME = /\.part-[0-9a-f]{12}$/u;

/** The most directory entries one sweep looks at. */
export const SWEEP_MAX_ENTRIES = 1024;

/** Waits until no write of this file is in flight (writes that start while it waits are waited for too). */
async function settled(put: Put): Promise<void> {
  while (put.writes.size > 0) await Promise.all([...put.writes]);
}

interface Put {
  readonly file: BulkFile;
  readonly target: string;
  readonly part: string;
  readonly handle: FileHandle;
  readonly hash: ReturnType<typeof createHash>;
  /** Writes in flight (each takes itself out when it settles): the chunks are numbered as they arrive, so they land in any order. */
  readonly writes: Set<Promise<void>>;
  failed: boolean;
  received: number;
}

/**
 * ONE FILE WRITTEN AS IT ARRIVES: into `<name>.part-<random>` (0600), hashed as each chunk comes in, and moved onto its name
 * (atomically) only when the size and the SHA-256 are exactly the pin's. Anything else removes the part: a name never holds
 * a file that was not verified, and a crash leaves at most a `.part-*` file the next put of the same name does not touch.
 */
export class Puts {
  private readonly open = new Map<number, Put>();
  /** The folders already swept of parts a dead host left behind. */
  private readonly swept = new Set<string>();
  private readonly startedMs: number;
  private readonly openFile: typeof open;

  constructor(parts: { readonly open?: typeof open; readonly nowMs?: () => number } = {}) {
    this.openFile = parts.open ?? open;
    this.startedMs = (parts.nowMs ?? Date.now)();
  }

  async begin(id: number, file: BulkFile): Promise<void> {
    checkSize(file.bytes);
    const target = pathOf(file);
    const part = `${target}.part-${randomBytes(6).toString('hex')}`;
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await this.sweep(dirname(target));
    const handle = await this.openFile(part, 'wx', 0o600);
    this.open.set(id, {
      file,
      target,
      part,
      handle,
      hash: createHash('sha256'),
      writes: new Set(),
      failed: false,
      received: 0,
    });
  }

  /** Takes one chunk, in order: hashed now, written at its own offset (so several writes may be in flight). */
  async chunk(put: number, data: Uint8Array): Promise<void> {
    const current = this.take(put);
    if (current.received + data.byteLength > current.file.bytes) {
      await this.abort(put);
      throw new BulkError(NOT_THE_PIN_SENTENCE);
    }
    // A write that already failed ends the file now: nothing more is taken for a file that cannot be whole.
    if (current.failed) {
      await this.abort(put);
      throw new BulkError(SAVE_FAILED_SENTENCE);
    }
    const at = current.received;
    current.received += data.byteLength;
    current.hash.update(data);
    const write: Promise<void> = current.handle.write(data, 0, data.byteLength, at).then(
      ({ bytesWritten }) => {
        if (bytesWritten !== data.byteLength) current.failed = true;
      },
      () => {
        current.failed = true;
      },
    );
    // Every write stays in the set until it settles, so a write started while another chunk waits is never lost track of.
    current.writes.add(write);
    void write.then(() => current.writes.delete(write));
    // Do not let the set grow without bound: wait for the writes that are far behind.
    if (current.writes.size >= 64) await settled(current);
  }

  /**
   * Ends the file: every write landed (none failed), it is the pin, and it is renamed onto its name. The answer is the device and
   * inode of the file that was written, which is the one now at the name.
   */
  async end(put: number): Promise<BulkIdentity> {
    const current = this.take(put);
    await settled(current);
    this.open.delete(put);
    let identity: BulkIdentity | undefined;
    try {
      if (current.failed) throw new BulkError(SAVE_FAILED_SENTENCE);
      if (current.received !== current.file.bytes || current.hash.digest('hex') !== current.file.sha256)
        throw new BulkError(NOT_THE_PIN_SENTENCE);
      await current.handle.sync();
      identity = await identityOfHandle(current.handle);
      if (identity === undefined) throw new BulkError(SAVE_FAILED_SENTENCE);
    } catch (error) {
      await current.handle.close().catch(() => undefined);
      await rm(current.part, { force: true });
      throw error;
    }
    await current.handle.close();
    try {
      await rename(current.part, current.target);
    } catch {
      await rm(current.part, { force: true });
      throw new BulkError(SAVE_FAILED_SENTENCE);
    }
    return identity;
  }

  async abort(put: number): Promise<void> {
    const current = this.open.get(put);
    if (current === undefined) return;
    this.open.delete(put);
    await settled(current);
    await current.handle.close().catch(() => undefined);
    await rm(current.part, { force: true });
  }

  /** Every file still being written is dropped (the lane is ending). */
  async abortAll(): Promise<void> {
    for (const put of [...this.open.keys()]) await this.abort(put);
  }

  /**
   * Removes the parts a host that died mid-download left in `folder` (once per folder per lane): `<name>.part-<12 hex>` regular
   * files that are older than this lane and not one of its own open puts. Bounded: at most {@link SWEEP_MAX_ENTRIES} entries are
   * looked at. A failure here never fails the put.
   */
  private async sweep(folder: string): Promise<void> {
    if (this.swept.has(folder)) return;
    this.swept.add(folder);
    try {
      const own = new Set([...this.open.values()].map(put => put.part));
      const names: string[] = [];
      const dir = await opendir(folder);
      try {
        // Stops after SWEEP_MAX_ENTRIES: a huge folder is never listed whole.
        for await (const entry of dir) {
          names.push(entry.name);
          if (names.length >= SWEEP_MAX_ENTRIES) break;
        }
      } finally {
        await dir.close().catch(() => undefined);
      }
      for (const name of names) {
        if (!PART_NAME.test(name)) continue;
        const path = join(folder, name);
        if (own.has(path)) continue;
        const handle = await open(path, NO_FOLLOW_READ).catch(() => undefined);
        if (handle === undefined) continue;
        const info = await handle.stat().catch(() => undefined);
        await handle.close().catch(() => undefined);
        if (info?.isFile() === true && info.mtimeMs < this.startedMs) await rm(path, { force: true });
      }
    } catch {
      // A folder that cannot be listed has nothing to sweep.
    }
  }

  private take(put: number): Put {
    const current = this.open.get(put);
    if (current === undefined) throw new BulkError('A speech file was not being saved.');
    return current;
  }
}

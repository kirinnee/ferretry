import { createHash, randomBytes } from 'node:crypto';
import { type FileHandle, mkdir, open, rename, rm } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import {
  BULK_CHUNK_BYTES,
  type BulkFile,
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

function checkSize(bytes: number): void {
  if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > MAX_BULK_FILE_BYTES)
    throw new BulkError('A speech file was a size this machine does not keep.');
}

/**
 * Whether the file at `file` is exactly its pin: its size, then its SHA-256, read 64 KiB at a time. A file that is longer or
 * shorter than the pin is not read at all. (Whether it moved while it was read is the daemon's to say: it compares the file's
 * state-port identity before and after, `file-proofs.ts`.)
 */
export async function hashFile(file: BulkFile): Promise<Extract<HostAnswer, { kind: 'bulk.hash' }>> {
  checkSize(file.bytes);
  let handle: FileHandle;
  try {
    handle = await open(pathOf(file), 'r');
  } catch {
    return { kind: 'bulk.hash', matches: false };
  }
  try {
    if ((await handle.stat()).size !== file.bytes) return { kind: 'bulk.hash', matches: false };
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(BULK_CHUNK_BYTES);
    let read = 0;
    while (read < file.bytes) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, file.bytes - read), read);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
      read += bytesRead;
    }
    return { kind: 'bulk.hash', matches: read === file.bytes && hash.digest('hex') === file.sha256 };
  } finally {
    await handle.close();
  }
}

interface Put {
  readonly file: BulkFile;
  readonly target: string;
  readonly part: string;
  readonly handle: FileHandle;
  readonly hash: ReturnType<typeof createHash>;
  /** Writes in flight: the chunks are numbered as they arrive, so they may land in any order. */
  writes: Promise<unknown>[];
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

  async begin(id: number, file: BulkFile): Promise<void> {
    checkSize(file.bytes);
    const target = pathOf(file);
    const part = `${target}.part-${randomBytes(6).toString('hex')}`;
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    const handle = await open(part, 'wx', 0o600);
    this.open.set(id, {
      file,
      target,
      part,
      handle,
      hash: createHash('sha256'),
      writes: [],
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
    const at = current.received;
    current.received += data.byteLength;
    current.hash.update(data);
    const write = current.handle.write(data, 0, data.byteLength, at).then(
      () => undefined,
      () => {
        current.failed = true;
      },
    );
    current.writes.push(write);
    // Do not let the list grow without bound: wait for the writes that are far behind.
    if (current.writes.length >= 64) {
      await Promise.all(current.writes);
      current.writes = [];
    }
  }

  /** Ends the file: all its writes landed, it is the pin, and it is renamed onto its name. */
  async end(put: number): Promise<void> {
    const current = this.take(put);
    await Promise.all(current.writes);
    this.open.delete(put);
    try {
      if (current.failed) throw new BulkError('A speech file could not be saved on this machine.');
      if (current.received !== current.file.bytes || current.hash.digest('hex') !== current.file.sha256)
        throw new BulkError(NOT_THE_PIN_SENTENCE);
      await current.handle.sync();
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
      throw new BulkError('A speech file could not be saved on this machine.');
    }
  }

  async abort(put: number): Promise<void> {
    const current = this.open.get(put);
    if (current === undefined) return;
    this.open.delete(put);
    await Promise.all(current.writes);
    await current.handle.close().catch(() => undefined);
    await rm(current.part, { force: true });
  }

  /** Every file still being written is dropped (the lane is ending). */
  async abortAll(): Promise<void> {
    for (const put of [...this.open.keys()]) await this.abort(put);
  }

  private take(put: number): Put {
    const current = this.open.get(put);
    if (current === undefined) throw new BulkError('A speech file was not being saved.');
    return current;
  }
}

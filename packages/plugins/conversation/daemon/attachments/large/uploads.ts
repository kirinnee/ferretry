import { createHash, type Hash } from 'node:crypto';
import { ApiError, type FencedPath, type RootHandle, type StatePort } from '@ferretry/kernel/contract';
import type { FerretAttachmentsRoot } from '@ferretry/core-ferrets/contract';
import type { Instant } from '@ferretry/std';
import {
  type AttachmentView,
  ATTACHMENT_LARGE_STATE,
  ATTACHMENT_UPLOAD_STATE,
  deliveredFilename,
  LARGE_FOLDER,
  type LargeFileNote,
  READ_RANGE_BYTES,
  SMALL_FILE_BYTES,
  type StoredFile,
  UPLOAD_IDLE_MS,
  UPLOAD_PARTS_FOLDER,
  UPLOAD_PIECE_BYTES,
  type UploadBeginRequest,
  type UploadPieceRequest,
  type UploadProgress,
  type UploadRecord,
} from '../../../contract/index.ts';
import type { AttachmentStore } from '../lib/ferret-attachments.ts';
import { type PaceAdmission, RelayPace } from './pace.ts';
import { roomRefusal } from './room.ts';

/** `<ferret>~<id>`, the name of one record in the state collections (the manifests' own spelling). */
const nameOf = (ferret: string, id: string): string => `${ferret}~${id}`;
const NOT_THERE = 'This file is not on this computer any more.';
const NO_FOLDER = 'This computer cannot take files in pieces right now. Try again in a minute, or send a smaller file.';

export interface UploadNeeds {
  readonly state: Pick<StatePort, 'read' | 'write' | 'list' | 'remove'>;
  /** The ferret's own attachments folder, or `undefined` when it cannot be reached (the ferret is gone, or this host takes no files in pieces). */
  readonly folderOf: (ferret: string) => Promise<FerretAttachmentsRoot | undefined>;
  readonly store: Pick<AttachmentStore, 'upload' | 'list' | 'lookup' | 'download'>;
  readonly nowMs: () => number;
  readonly randomHex: () => string;
  readonly pace: RelayPace;
}

/** Whether a call came over the relay. A connection that is not one has no pace; one that cannot be told is the relay. */
export type Carrier = 'relay' | 'free';

interface Hashing {
  readonly hash: Hash;
  at: number;
}

const refusal = (status: number, sentence: string, code: string, extra?: Readonly<Record<string, unknown>>): ApiError =>
  new ApiError(status, sentence, code, undefined, extra);

/**
 * THE UPLOAD DOOR'S WORK. An upload is a temp file `attachments/.uploads/<id>.part` written by the kernel's `pieces`, and a
 * small record in Conversation's own state (so it goes on after a restart). Up to 32 MiB the finished file is handed to the
 * ordinary store, exactly as a one-request upload always was; above it the temp is moved once onto
 * `attachments/large/<id>/<name>` and a note says what was sent. Neither the daemon nor the app holds more than one piece
 * (a file up to 32 MiB is read back whole only to be stored as today).
 */
export class Uploads {
  /** The running hash of the bytes in order, per upload; lost on a restart and rebuilt from the disk when it is needed. */
  private readonly hashing = new Map<string, Hashing>();
  /** How far each upload is, as last told: the room check counts what the OTHERS still have to write. */
  private readonly known = new Map<string, number>();
  private readonly touched = new Map<string, number>();

  /** `smallBytes` is only for a test that must not write 33 MiB: the product's number is {@link SMALL_FILE_BYTES}. */
  constructor(
    private readonly needs: UploadNeeds,
    private readonly smallBytes: number = SMALL_FILE_BYTES,
  ) {}

  private async door(
    ferret: string,
  ): Promise<{ readonly door: FerretAttachmentsRoot; readonly pieces: NonNullable<RootHandle['pieces']> }> {
    const door = await this.needs.folderOf(ferret);
    const pieces = door?.root.pieces;
    if (door === undefined || pieces === undefined) throw refusal(503, NO_FOLDER, 'upload_unavailable');
    return { door, pieces };
  }

  private path(root: RootHandle, relative: string): FencedPath {
    const named = root.resolve(relative);
    if (!named.ok)
      throw refusal(400, 'That file name cannot be used. Rename the file and send it again.', 'upload_invalid');
    return named.value;
  }

  private partOf(root: RootHandle, uploadId: string): FencedPath {
    return this.path(root, `${UPLOAD_PARTS_FOLDER}/${uploadId}.part`);
  }

  private async record(ferret: string, uploadId: string): Promise<UploadRecord> {
    const read = await this.needs.state.read(ATTACHMENT_UPLOAD_STATE, nameOf(ferret, uploadId));
    if (!read.ok || read.value === undefined)
      throw refusal(404, 'This upload is not there any more. Send the file again.', 'upload_not_found');
    return read.value;
  }

  private async records(ferret: string): Promise<readonly UploadRecord[]> {
    const prefix = `${ferret}~`;
    const found: UploadRecord[] = [];
    for (const name of await this.needs.state.list(ATTACHMENT_UPLOAD_STATE)) {
      if (!name.startsWith(prefix)) continue;
      const read = await this.needs.state.read(ATTACHMENT_UPLOAD_STATE, name);
      if (read.ok && read.value !== undefined) found.push(read.value);
    }
    return found;
  }

  /** What every running upload of this computer still has to write, except `except`. */
  private async reserved(except: string | undefined): Promise<number> {
    let total = 0;
    for (const name of await this.needs.state.list(ATTACHMENT_UPLOAD_STATE)) {
      const read = await this.needs.state.read(ATTACHMENT_UPLOAD_STATE, name);
      if (!read.ok || read.value === undefined || read.value.uploadId === except || read.value.done !== undefined)
        continue;
      total += Math.max(0, read.value.size - (this.known.get(read.value.uploadId) ?? 0));
    }
    return total;
  }

  private progress(record: UploadRecord, next: number, waitMs: number, pausedUntilMs?: number): UploadProgress {
    return {
      uploadId: record.uploadId as UploadProgress['uploadId'],
      size: record.size,
      next,
      pieceBytes: UPLOAD_PIECE_BYTES,
      waitMs,
      ...(pausedUntilMs === undefined ? {} : { pausedUntil: new Date(pausedUntilMs).toISOString() as Instant }),
    };
  }

  /** Pace one move of `bytes` of file: `waitMs` when it may go, or the refusal that says when to come back. */
  pace(carrier: Carrier, bytes: number): number {
    if (carrier === 'free') return 0;
    const answer: PaceAdmission = this.needs.pace.admit(bytes);
    if (answer.kind === 'go') return answer.waitMs;
    if (answer.kind === 'slow')
      throw refusal(429, 'Slow down: files go at a steady pace so the chats keep working.', 'pace', {
        retryAfterMs: answer.retryAfterMs,
      });
    throw refusal(
      429,
      'The relay is nearly full for today. This file waits and goes on by itself after the change of day.',
      'upload_paused',
      { resumeAtMs: answer.resumeAtMs, pausedUntil: new Date(answer.resumeAtMs).toISOString() },
    );
  }

  async begin(ferret: string, request: UploadBeginRequest): Promise<UploadProgress> {
    const { door, pieces } = await this.door(ferret);
    const filename = deliveredFilename(request.filename);
    // The same file chosen again (same name, size and first piece) finds the upload it was and goes on there.
    const again = (await this.records(ferret)).find(
      row => row.filename === filename && row.size === request.size && row.first === request.first,
    );
    if (again !== undefined) {
      const held =
        again.done === undefined ? await pieces.held(this.partOf(door.root, again.uploadId)) : { size: again.size };
      if (held !== undefined) {
        this.known.set(again.uploadId, held.size);
        await this.touch(ferret, again, true);
        return this.progress(again, held.size, 0);
      }
    }
    const sentence = roomRefusal(request.size, await door.freeBytes(), await this.reserved(undefined));
    if (sentence !== undefined) throw refusal(507, sentence, 'upload_no_room');
    const record: UploadRecord = {
      format: 1,
      uploadId: `up_${this.needs.randomHex()}`,
      filename,
      mime: request.mime,
      size: request.size,
      first: request.first,
      createdAt: new Date(this.needs.nowMs()).toISOString() as Instant,
      touchedMs: this.needs.nowMs(),
    };
    const begun = await pieces.begin(this.partOf(door.root, record.uploadId));
    if (begun.outcome === 'exists') throw refusal(409, 'Try sending the file again.', 'upload_conflict');
    await this.needs.state.write(ATTACHMENT_UPLOAD_STATE, record, nameOf(ferret, record.uploadId));
    this.known.set(record.uploadId, 0);
    return this.progress(record, 0, 0);
  }

  private async touch(ferret: string, record: UploadRecord, force = false): Promise<void> {
    const now = this.needs.nowMs();
    if (!force && now - (this.touched.get(record.uploadId) ?? 0) < 60_000) return;
    this.touched.set(record.uploadId, now);
    await this.needs.state.write(
      ATTACHMENT_UPLOAD_STATE,
      { ...record, touchedMs: now },
      nameOf(ferret, record.uploadId),
    );
  }

  async piece(
    ferret: string,
    uploadId: string,
    request: UploadPieceRequest,
    carrier: Carrier,
  ): Promise<UploadProgress> {
    const { door, pieces } = await this.door(ferret);
    const record = await this.record(ferret, uploadId);
    if (record.done !== undefined) return this.progress(record, record.size, 0);
    const bytes = decode(request.base64);
    if (bytes.length === 0 || bytes.length > UPLOAD_PIECE_BYTES || request.offset + bytes.length > record.size)
      throw refusal(400, 'That piece does not fit the file. Send the file again.', 'upload_invalid');
    const part = this.partOf(door.root, uploadId);
    const held = (await pieces.held(part))?.size;
    if (held === undefined)
      throw refusal(404, 'This upload is not there any more. Send the file again.', 'upload_not_found');
    // A piece at the wrong place is answered with the right place; one that is already there changes nothing.
    if (request.offset > held || request.offset + bytes.length <= held) {
      this.known.set(uploadId, held);
      return this.progress(record, held, 0);
    }
    const waitMs = this.pace(carrier, bytes.length);
    // The room is asked again on the way: the disk may have filled since begin, and all running uploads count together.
    const sentence = roomRefusal(record.size - held, await door.freeBytes(), await this.reserved(uploadId));
    if (sentence !== undefined) throw refusal(507, sentence, 'upload_no_room');
    const { size } = await pieces.write(part, request.offset, bytes);
    const running = this.hashing.get(uploadId);
    if (running !== undefined) {
      if (running.at === request.offset) {
        running.hash.update(bytes);
        running.at = request.offset + bytes.length;
      } else if (running.at < request.offset || running.at > request.offset + bytes.length)
        this.hashing.delete(uploadId);
      else {
        // The first bytes of this piece were already hashed: only the rest is new.
        running.hash.update(bytes.subarray(running.at - request.offset));
        running.at = request.offset + bytes.length;
      }
    } else if (request.offset === 0) {
      const hash = createHash('sha256');
      hash.update(bytes);
      this.hashing.set(uploadId, { hash, at: bytes.length });
    }
    this.known.set(uploadId, size);
    await this.touch(ferret, record);
    return this.progress(record, size, waitMs);
  }

  async how(ferret: string, uploadId: string): Promise<UploadProgress> {
    const { door, pieces } = await this.door(ferret);
    const record = await this.record(ferret, uploadId);
    if (record.done !== undefined) return this.progress(record, record.size, 0);
    const held = await pieces.held(this.partOf(door.root, uploadId));
    if (held === undefined)
      throw refusal(404, 'This upload is not there any more. Send the file again.', 'upload_not_found');
    this.known.set(uploadId, held.size);
    return this.progress(record, held.size, 0);
  }

  /** The SHA-256 of what lies in the temp: the running hash when it covers it all, else the rest read back from the disk. */
  private async hashOf(root: RootHandle, uploadId: string, size: number): Promise<string> {
    let running = this.hashing.get(uploadId);
    if (running === undefined || running.at > size) {
      running = { hash: createHash('sha256'), at: 0 };
      this.hashing.set(uploadId, running);
    }
    const part = this.partOf(root, uploadId);
    while (running.at < size) {
      const window = await root.readBytes(part, {
        offset: running.at,
        length: Math.min(READ_RANGE_BYTES, size - running.at),
      });
      if (window.length === 0)
        throw refusal(409, 'The file on this computer is not complete. Send it again.', 'upload_incomplete');
      running.hash.update(window);
      running.at += window.length;
    }
    return running.hash.copy().digest('hex');
  }

  async finish(ferret: string, uploadId: string): Promise<AttachmentView> {
    const { door, pieces } = await this.door(ferret);
    const record = await this.record(ferret, uploadId);
    if (record.done !== undefined) return await this.viewOf(ferret, record.done);
    const part = this.partOf(door.root, uploadId);
    const held = (await pieces.held(part))?.size;
    if (held !== record.size)
      throw refusal(
        409,
        'The file is not all here yet. Wait for the upload to go on, or send it again.',
        'upload_incomplete',
        {
          next: held ?? 0,
        },
      );
    const sha256 = await this.hashOf(door.root, uploadId, record.size);
    const id = `att_${sha256}`;
    let view: AttachmentView;
    if (record.size <= this.smallBytes) {
      const whole = new Uint8Array(record.size);
      for (let at = 0; at < record.size; at += READ_RANGE_BYTES)
        whole.set(
          await door.root.readBytes(part, { offset: at, length: Math.min(READ_RANGE_BYTES, record.size - at) }),
          at,
        );
      view = await this.needs.store.upload(ferret, { filename: record.filename, mime: record.mime, bytes: whole });
      await pieces.abandon(part);
    } else {
      const to = this.path(door.root, `${LARGE_FOLDER}/${id}/${deliveredFilename(record.filename)}`);
      try {
        const moved = await pieces.finish(part, to, { size: record.size, sha256 });
        if (moved.outcome === 'exists') await pieces.abandon(part);
      } catch (error) {
        throw refusal(500, 'The file arrived damaged and was not kept. Send it again.', 'upload_damaged', {
          detail: error instanceof Error ? error.name : 'error',
        });
      }
      const note: LargeFileNote = {
        format: 1,
        id: id as LargeFileNote['id'],
        filename: deliveredFilename(record.filename),
        mime: record.mime,
        size: record.size,
        sha256,
        createdAt: new Date(this.needs.nowMs()).toISOString() as Instant,
      };
      await this.needs.state.write(ATTACHMENT_LARGE_STATE, note, nameOf(ferret, id));
      view = { id, filename: note.filename, mime: note.mime, size: note.size, sha256, createdAt: note.createdAt };
    }
    this.hashing.delete(uploadId);
    await this.needs.state.write(
      ATTACHMENT_UPLOAD_STATE,
      { ...record, done: id, touchedMs: this.needs.nowMs() },
      nameOf(ferret, uploadId),
    );
    return view;
  }

  private async viewOf(ferret: string, id: string): Promise<AttachmentView> {
    const note = await this.needs.state.read(ATTACHMENT_LARGE_STATE, nameOf(ferret, id));
    if (note.ok && note.value !== undefined) {
      const { format: _format, ...view } = note.value;
      return view;
    }
    return await this.needs.store.lookup(ferret, id);
  }

  async cancel(ferret: string, uploadId: string): Promise<void> {
    const door = await this.needs.folderOf(ferret);
    const read = await this.needs.state.read(ATTACHMENT_UPLOAD_STATE, nameOf(ferret, uploadId));
    const finished = read.ok && read.value?.done !== undefined;
    if (door?.root.pieces !== undefined && !finished) await door.root.pieces.abandon(this.partOf(door.root, uploadId));
    await this.needs.state.remove(ATTACHMENT_UPLOAD_STATE, nameOf(ferret, uploadId));
    this.hashing.delete(uploadId);
    this.known.delete(uploadId);
    this.touched.delete(uploadId);
  }

  /** Removes every upload with no piece for {@link UPLOAD_IDLE_MS}; a finished record goes the same way. */
  async sweep(): Promise<number> {
    let removed = 0;
    for (const name of await this.needs.state.list(ATTACHMENT_UPLOAD_STATE)) {
      const read = await this.needs.state.read(ATTACHMENT_UPLOAD_STATE, name);
      if (!read.ok || read.value === undefined || this.needs.nowMs() - read.value.touchedMs < UPLOAD_IDLE_MS) continue;
      const ferret = name.slice(0, name.indexOf('~'));
      await this.cancel(ferret, read.value.uploadId).catch(() => undefined);
      removed += 1;
    }
    return removed;
  }

  /** Every file of the ferret, newest first: what was sent, whatever its size. */
  async list(ferret: string): Promise<readonly StoredFile[]> {
    const door = await this.needs.folderOf(ferret);
    const files: StoredFile[] = (await this.needs.store.list(ferret)).map(view => ({
      id: view.id,
      filename: view.filename,
      mime: view.mime,
      size: view.size,
      createdAt: view.createdAt,
      large: false,
      present: true,
    }));
    const prefix = `${ferret}~`;
    for (const name of await this.needs.state.list(ATTACHMENT_LARGE_STATE)) {
      if (!name.startsWith(prefix)) continue;
      const read = await this.needs.state.read(ATTACHMENT_LARGE_STATE, name);
      if (!read.ok || read.value === undefined) continue;
      const note = read.value;
      const named = door?.root.resolve(`${LARGE_FOLDER}/${note.id}/${note.filename}`);
      const present =
        door !== undefined && named?.ok === true && (await door.root.fileIdentity(named.value)) !== undefined;
      files.push({
        id: note.id,
        filename: note.filename,
        mime: note.mime,
        size: note.size,
        createdAt: note.createdAt,
        large: true,
        present,
      });
    }
    return files.sort((a, b) =>
      a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id < b.id ? -1 : 1,
    );
  }

  /** A file's size and name, from its note or manifest alone: nothing of the file is read. */
  async stat(ferret: string, id: string): Promise<{ readonly size: number; readonly filename: string }> {
    const note = await this.needs.state.read(ATTACHMENT_LARGE_STATE, nameOf(ferret, id));
    if (note.ok && note.value !== undefined) return { size: note.value.size, filename: note.value.filename };
    const view = await this.needs.store.lookup(ferret, id);
    return { size: view.size, filename: view.filename };
  }

  /**
   * `length` bytes of one file from `offset`, at most {@link READ_RANGE_BYTES}, and its size and name. A large file is read
   * through the folder's own descriptor; a file up to 32 MiB is the ordinary store's.
   */
  async read(
    ferret: string,
    id: string,
    offset: number,
    length: number,
  ): Promise<{ readonly size: number; readonly filename: string; readonly bytes: Uint8Array }> {
    const note = await this.needs.state.read(ATTACHMENT_LARGE_STATE, nameOf(ferret, id));
    if (note.ok && note.value !== undefined) {
      const door = await this.needs.folderOf(ferret);
      if (door === undefined) throw refusal(404, NOT_THERE, 'attachment_not_found');
      const named = this.path(door.root, `${LARGE_FOLDER}/${id}/${note.value.filename}`);
      try {
        const bytes = await door.root.readBytes(named, {
          offset,
          length: Math.max(0, Math.min(length, READ_RANGE_BYTES, note.value.size - offset)),
        });
        return { size: note.value.size, filename: note.value.filename, bytes };
      } catch {
        throw refusal(404, NOT_THERE, 'attachment_not_found');
      }
    }
    const found = await this.needs.store.download(ferret, id);
    return {
      size: found.bytes.byteLength,
      filename: found.attachment.filename,
      bytes: found.bytes.subarray(
        offset,
        Math.min(found.bytes.byteLength, offset + Math.min(length, READ_RANGE_BYTES)),
      ),
    };
  }
}

function decode(base64: string): Uint8Array {
  try {
    return new Uint8Array(Buffer.from(atob(base64), 'latin1'));
  } catch {
    throw refusal(400, 'That piece could not be read. Send it again.', 'upload_invalid');
  }
}

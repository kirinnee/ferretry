import { createHash, type Hash } from 'node:crypto';
import { ApiError, type StatePort } from '@ferretry/kernel/contract';
import type { FerretFileDoor } from '@ferretry/core-ferrets/contract';
import type { Instant } from '@ferretry/std';
import {
  type AttachmentView,
  ATTACHMENT_LARGE_STATE,
  ATTACHMENT_UPLOAD_STATE,
  deliveredFilename,
  type LargeFileNote,
  READ_RANGE_BYTES,
  SMALL_FILE_BYTES,
  type StoredFile,
  UPLOAD_IDLE_MS,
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
const GONE = 'This upload is not there any more. Send the file again.';
const DAMAGED = 'The file arrived damaged and was not kept. Send it again.';
/** While the daemon reads what it holds, or checks the file, the app asks again after this long. */
const BUSY_ASK_AGAIN_MS = 1000;

export interface UploadNeeds {
  readonly state: Pick<StatePort, 'read' | 'write' | 'list' | 'remove'>;
  /** The ferret's file door, or `undefined` when it cannot be reached (the ferret is gone, or this host takes no files in pieces). */
  readonly doorOf: (ferret: string) => Promise<FerretFileDoor | undefined>;
  readonly store: Pick<AttachmentStore, 'upload' | 'list' | 'lookup' | 'download'>;
  readonly nowMs: () => number;
  /** 32 random hex characters made by the daemon: an upload id is never taken from an app. */
  readonly randomHex: () => string;
  readonly pace: RelayPace;
}

/** Whether a call came over the relay. A connection that is not one has no pace; one that cannot be told is the relay. */
export type Carrier = 'relay' | 'free';

interface Hashing {
  readonly hash: Hash;
  /** The bytes hashed, in order from 0. */
  at: number;
}

const refusal = (status: number, sentence: string, code: string, extra?: Readonly<Record<string, unknown>>): ApiError =>
  new ApiError(status, sentence, code, undefined, extra);

/**
 * THE UPLOAD DOOR'S WORK. An unfinished upload is a file in the ferret's own session folder at `uploads/<id>` (never in
 * `attachments/`, so the ferret never sees half a file) written by the kernel's `pieces`, and a small record in
 * Conversation's own state (so it goes on after a restart).
 *
 * The daemon hashes the bytes as the pieces come (they come in order); the app never sends a hash of the whole. `finish`
 * answers at once with `checking`; the check (the file on the disk against that hash, then the move onto its name) goes on in
 * the daemon and the app asks "how far" until it says `done` or says why not. A restart in the middle starts the check
 * again; a restart in the middle of receiving first reads what is there (`reading`). Up to 32 MiB the finished file is handed
 * to the ordinary store, exactly as a one-request upload always was; above it the file is moved once onto
 * `attachments/large/<id>/<name>` and a note says what was sent.
 */
export class Uploads {
  /** The running hash of the bytes in order, per upload; lost on a restart and rebuilt from the disk when it is needed. */
  private readonly hashing = new Map<string, Hashing>();
  /** The background work in hand: reading what is there after a restart, and the check after `finish`. */
  private readonly rebuilding = new Map<string, Promise<void>>();
  private readonly checking = new Map<string, Promise<void>>();
  /** How far each upload is, as last told: the room check counts what the OTHERS still have to write. */
  private readonly known = new Map<string, number>();
  private readonly touched = new Map<string, number>();

  /** `smallBytes` is only for a test that must not write 33 MiB: the product's number is {@link SMALL_FILE_BYTES}. */
  constructor(
    private readonly needs: UploadNeeds,
    private readonly smallBytes: number = SMALL_FILE_BYTES,
  ) {}

  private async door(ferret: string): Promise<FerretFileDoor> {
    const door = await this.needs.doorOf(ferret);
    if (door === undefined) throw refusal(503, NO_FOLDER, 'upload_unavailable');
    return door;
  }

  private async record(ferret: string, uploadId: string): Promise<UploadRecord> {
    const read = await this.needs.state.read(ATTACHMENT_UPLOAD_STATE, nameOf(ferret, uploadId));
    if (!read.ok || read.value === undefined) throw refusal(404, GONE, 'upload_not_found');
    return read.value;
  }

  private async save(ferret: string, record: UploadRecord): Promise<UploadRecord> {
    await this.needs.state.write(ATTACHMENT_UPLOAD_STATE, record, nameOf(ferret, record.uploadId));
    return record;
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
      if (!read.ok || read.value === undefined || read.value.uploadId === except || read.value.phase !== 'receiving')
        continue;
      total += Math.max(0, read.value.size - (this.known.get(read.value.uploadId) ?? 0));
    }
    return total;
  }

  private async progress(ferret: string, record: UploadRecord, next: number, waitMs: number): Promise<UploadProgress> {
    const base = {
      uploadId: record.uploadId as UploadProgress['uploadId'],
      size: record.size,
      pieceBytes: UPLOAD_PIECE_BYTES,
    } as const;
    if (record.phase === 'done' && record.done !== undefined)
      return {
        ...base,
        state: 'done',
        next: record.size,
        waitMs: 0,
        attachment: await this.viewOf(ferret, record.done),
      };
    if (record.phase === 'failed')
      return { ...base, state: 'failed', next, waitMs: 0, failure: record.failure ?? DAMAGED };
    if (record.phase === 'checking')
      return { ...base, state: 'checking', next: record.size, waitMs: BUSY_ASK_AGAIN_MS };
    const ready = next === 0 || this.hashing.get(record.uploadId)?.at === next;
    return { ...base, state: ready ? 'receiving' : 'reading', next, waitMs: ready ? waitMs : BUSY_ASK_AGAIN_MS };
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

  /** Reads what is held into a fresh hash, in the background (after a restart); until it is done no piece is taken. */
  private rebuild(ferret: string, uploadId: string, held: number): Promise<void> {
    const running = this.rebuilding.get(uploadId);
    if (running !== undefined) return running;
    const work = (async () => {
      const door = await this.door(ferret);
      const hash = createHash('sha256');
      let at = 0;
      while (at < held) {
        const window = await door.readPart(uploadId, at, Math.min(READ_RANGE_BYTES, held - at));
        if (window.length === 0) return;
        hash.update(window);
        at += window.length;
      }
      this.hashing.set(uploadId, { hash, at });
    })()
      .catch(() => undefined)
      .finally(() => this.rebuilding.delete(uploadId));
    this.rebuilding.set(uploadId, work);
    return work;
  }

  /** Whether the running hash covers all `held` bytes; when it does not, the reading of what is there is begun. */
  private hashReady(ferret: string, uploadId: string, held: number): boolean {
    if (held === 0) {
      if (this.hashing.get(uploadId)?.at !== 0) this.hashing.set(uploadId, { hash: createHash('sha256'), at: 0 });
      return true;
    }
    if (this.hashing.get(uploadId)?.at === held) return true;
    this.hashing.delete(uploadId);
    void this.rebuild(ferret, uploadId, held);
    return false;
  }

  async begin(ferret: string, request: UploadBeginRequest): Promise<UploadProgress> {
    const door = await this.door(ferret);
    const filename = deliveredFilename(request.filename);
    // The same file chosen again (same name, size and first piece) finds the upload it was and goes on there.
    for (const row of await this.records(ferret)) {
      if (row.filename !== filename || row.size !== request.size || row.first !== request.first) continue;
      if (row.phase === 'failed') {
        await this.cancel(ferret, row.uploadId);
        continue;
      }
      if (row.phase === 'done') return await this.progress(ferret, row, row.size, 0);
      if (row.phase === 'receiving') {
        const held = await door.held(row.uploadId);
        if (held === undefined) {
          await this.cancel(ferret, row.uploadId);
          continue;
        }
        this.known.set(row.uploadId, held.size);
        await this.touch(ferret, row, true);
      }
      return await this.how(ferret, row.uploadId);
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
      phase: 'receiving',
    };
    if ((await door.begin(record.uploadId)) === 'exists')
      throw refusal(409, 'Try sending the file again.', 'upload_conflict');
    await this.save(ferret, record);
    this.known.set(record.uploadId, 0);
    this.hashing.set(record.uploadId, { hash: createHash('sha256'), at: 0 });
    return await this.progress(ferret, record, 0, 0);
  }

  private async touch(ferret: string, record: UploadRecord, force = false): Promise<void> {
    const now = this.needs.nowMs();
    if (!force && now - (this.touched.get(record.uploadId) ?? 0) < 60_000) return;
    this.touched.set(record.uploadId, now);
    await this.save(ferret, { ...record, touchedMs: now });
  }

  async piece(
    ferret: string,
    uploadId: string,
    request: UploadPieceRequest,
    carrier: Carrier,
  ): Promise<UploadProgress> {
    const door = await this.door(ferret);
    const record = await this.record(ferret, uploadId);
    if (record.phase !== 'receiving') return await this.how(ferret, uploadId);
    const bytes = decode(request.base64);
    if (bytes.length === 0 || bytes.length > UPLOAD_PIECE_BYTES || request.offset + bytes.length > record.size)
      throw refusal(400, 'That piece does not fit the file. Send the file again.', 'upload_invalid');
    const held = (await door.held(uploadId))?.size;
    if (held === undefined) throw refusal(404, GONE, 'upload_not_found');
    this.known.set(uploadId, held);
    // A piece at the wrong place is answered with the right place; one that is already there changes nothing.
    if (request.offset > held || request.offset + bytes.length <= held)
      return await this.progress(ferret, record, held, 0);
    // After a restart the daemon first reads what is there; until it has, no piece is taken.
    if (!this.hashReady(ferret, uploadId, held)) return await this.progress(ferret, record, held, 0);
    const waitMs = this.pace(carrier, bytes.length);
    // The room is asked again on the way: the disk may have filled since begin, and all running uploads count together.
    const sentence = roomRefusal(record.size - held, await door.freeBytes(), await this.reserved(uploadId));
    if (sentence !== undefined) throw refusal(507, sentence, 'upload_no_room');
    const { size } = await door.write(uploadId, request.offset, bytes);
    const running = this.hashing.get(uploadId);
    if (running !== undefined) {
      running.hash.update(bytes.subarray(held - request.offset));
      running.at = request.offset + bytes.length;
    }
    this.known.set(uploadId, size);
    await this.touch(ferret, record);
    return await this.progress(ferret, record, size, waitMs);
  }

  async how(ferret: string, uploadId: string): Promise<UploadProgress> {
    const door = await this.door(ferret);
    const record = await this.record(ferret, uploadId);
    if (record.phase === 'done' || record.phase === 'failed')
      return await this.progress(ferret, record, record.size, 0);
    if (record.phase === 'checking') {
      this.startCheck(ferret, record);
      return await this.progress(ferret, record, record.size, 0);
    }
    const held = await door.held(uploadId);
    if (held === undefined) throw refusal(404, GONE, 'upload_not_found');
    this.known.set(uploadId, held.size);
    this.hashReady(ferret, uploadId, held.size);
    return await this.progress(ferret, record, held.size, 0);
  }

  /** All bytes are here: answers at once with `checking`; the check goes on in the daemon. */
  async finish(ferret: string, uploadId: string): Promise<UploadProgress> {
    const door = await this.door(ferret);
    const record = await this.record(ferret, uploadId);
    if (record.phase !== 'receiving') return await this.how(ferret, uploadId);
    const held = (await door.held(uploadId))?.size;
    if (held !== record.size)
      throw refusal(
        409,
        'The file is not all here yet. Wait for the upload to go on, or send it again.',
        'upload_incomplete',
        { next: held ?? 0 },
      );
    const checking = await this.save(ferret, { ...record, phase: 'checking', touchedMs: this.needs.nowMs() });
    this.startCheck(ferret, checking);
    return await this.progress(ferret, checking, checking.size, 0);
  }

  private startCheck(ferret: string, record: UploadRecord): void {
    if (this.checking.has(record.uploadId)) return;
    const work = this.check(ferret, record)
      .catch(async (error: unknown) => {
        const sentence = error instanceof ApiError ? error.message : DAMAGED;
        await this.fail(ferret, record, sentence).catch(() => undefined);
      })
      .finally(() => this.checking.delete(record.uploadId));
    this.checking.set(record.uploadId, work);
  }

  private async fail(ferret: string, record: UploadRecord, sentence: string): Promise<void> {
    await (await this.needs.doorOf(ferret))?.abandon(record.uploadId).catch(() => undefined);
    this.hashing.delete(record.uploadId);
    await this.save(ferret, { ...record, phase: 'failed', failure: sentence, touchedMs: this.needs.nowMs() });
  }

  /** The check: the hash of what was received, the file on the disk against it, then the move onto its name. */
  private async check(ferret: string, record: UploadRecord): Promise<void> {
    const door = await this.door(ferret);
    const held = (await door.held(record.uploadId))?.size;
    if (held !== record.size) return await this.fail(ferret, record, GONE);
    // After a restart the hash is read from what is on the disk first (the same reading `reading` shows while it runs).
    if (this.hashing.get(record.uploadId)?.at !== record.size) {
      this.hashing.delete(record.uploadId);
      await this.rebuild(ferret, record.uploadId, record.size);
    }
    const running = this.hashing.get(record.uploadId);
    if (running === undefined || running.at !== record.size) return await this.fail(ferret, record, DAMAGED);
    const sha256 = running.hash.copy().digest('hex');
    const id = `att_${sha256}`;
    const name = deliveredFilename(record.filename);
    if (record.size <= this.smallBytes) {
      const whole = new Uint8Array(record.size);
      for (let at = 0; at < record.size; at += READ_RANGE_BYTES)
        whole.set(await door.readPart(record.uploadId, at, Math.min(READ_RANGE_BYTES, record.size - at)), at);
      // The file on the disk must still be what was hashed.
      if (createHash('sha256').update(whole).digest('hex') !== sha256) return await this.fail(ferret, record, DAMAGED);
      await this.needs.store.upload(ferret, { filename: record.filename, mime: record.mime, bytes: whole });
      await door.abandon(record.uploadId);
    } else {
      let moved: 'published' | 'exists';
      try {
        moved = await door.finish(record.uploadId, id, name, { size: record.size, sha256 });
      } catch {
        return await this.fail(ferret, record, DAMAGED);
      }
      if (moved === 'exists') {
        // The same file was sent before: its place is taken. That is success, with the file that is there, once its size
        // is right; the new one is given up.
        if ((await door.sizeOf(id, name)) !== record.size)
          return await this.fail(
            ferret,
            record,
            'A file with this name is already here and is not the same size. Rename the file and send it again.',
          );
        await door.abandon(record.uploadId);
      }
      const note: LargeFileNote = {
        format: 1,
        id: id as LargeFileNote['id'],
        filename: name,
        mime: record.mime,
        size: record.size,
        sha256,
        createdAt: new Date(this.needs.nowMs()).toISOString() as Instant,
      };
      const earlier = await this.needs.state.read(ATTACHMENT_LARGE_STATE, nameOf(ferret, id));
      if (!earlier.ok || earlier.value === undefined)
        await this.needs.state.write(ATTACHMENT_LARGE_STATE, note, nameOf(ferret, id));
    }
    this.hashing.delete(record.uploadId);
    await this.save(ferret, { ...record, phase: 'done', done: id, touchedMs: this.needs.nowMs() });
  }

  /** Every unfinished check of every ferret goes on after a restart: called once when the daemon is up. */
  async resume(): Promise<void> {
    for (const name of await this.needs.state.list(ATTACHMENT_UPLOAD_STATE)) {
      const read = await this.needs.state.read(ATTACHMENT_UPLOAD_STATE, name);
      if (read.ok && read.value?.phase === 'checking') this.startCheck(name.slice(0, name.indexOf('~')), read.value);
    }
  }

  /** Waits for the check of one upload to end (a test's, and a stop's, hook). */
  async settled(uploadId: string): Promise<void> {
    await this.checking.get(uploadId);
    await this.rebuilding.get(uploadId);
  }

  private async viewOf(ferret: string, id: string): Promise<AttachmentView> {
    const note = await this.needs.state.read(ATTACHMENT_LARGE_STATE, nameOf(ferret, id));
    if (note.ok && note.value !== undefined) {
      const { format: _format, ...view } = note.value;
      return view;
    }
    // A file up to 32 MiB: the ordinary store knows it by its id (the id is the content address of the same bytes).
    return await this.needs.store.lookup(ferret, id);
  }

  async cancel(ferret: string, uploadId: string): Promise<void> {
    const read = await this.needs.state.read(ATTACHMENT_UPLOAD_STATE, nameOf(ferret, uploadId));
    if (!(read.ok && read.value?.phase === 'done'))
      await (await this.needs.doorOf(ferret))?.abandon(uploadId).catch(() => undefined);
    await this.needs.state.remove(ATTACHMENT_UPLOAD_STATE, nameOf(ferret, uploadId));
    this.hashing.delete(uploadId);
    this.known.delete(uploadId);
    this.touched.delete(uploadId);
  }

  /** Removes every upload with no piece for {@link UPLOAD_IDLE_MS}; a finished or failed record goes the same way. */
  async sweep(): Promise<number> {
    let removed = 0;
    for (const name of await this.needs.state.list(ATTACHMENT_UPLOAD_STATE)) {
      const read = await this.needs.state.read(ATTACHMENT_UPLOAD_STATE, name);
      if (!read.ok || read.value === undefined || this.needs.nowMs() - read.value.touchedMs < UPLOAD_IDLE_MS) continue;
      if (this.checking.has(read.value.uploadId)) continue;
      await this.cancel(name.slice(0, name.indexOf('~')), read.value.uploadId).catch(() => undefined);
      removed += 1;
    }
    return removed;
  }

  /** Every file of the ferret, newest first: what was sent, whatever its size. */
  async list(ferret: string): Promise<readonly StoredFile[]> {
    const door = await this.needs.doorOf(ferret);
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
      const present =
        door !== undefined && (await door.sizeOf(note.id, note.filename).catch(() => undefined)) !== undefined;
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

  /** One stored file by its id, from its note or manifest alone: `large` says it lies once in the ferret's own folder. */
  async lookup(ferret: string, id: string): Promise<AttachmentView & { readonly large?: true }> {
    const note = await this.needs.state.read(ATTACHMENT_LARGE_STATE, nameOf(ferret, id));
    if (note.ok && note.value !== undefined) {
      const { format: _format, ...view } = note.value;
      return { ...view, large: true };
    }
    return await this.needs.store.lookup(ferret, id);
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
      const door = await this.needs.doorOf(ferret);
      if (door === undefined) throw refusal(404, NOT_THERE, 'attachment_not_found');
      try {
        const want = Math.max(0, Math.min(length, READ_RANGE_BYTES, note.value.size - offset));
        return {
          size: note.value.size,
          filename: note.value.filename,
          bytes: await door.readLarge(id, note.value.filename, offset, want),
        };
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

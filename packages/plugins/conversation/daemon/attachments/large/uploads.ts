import { createHash, type Hash } from 'node:crypto';
import { basename } from 'node:path';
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
import { AttachmentError, type AttachmentStore } from '../lib/ferret-attachments.ts';
import type { PaceVerdict, RelayPace } from './pace.ts';
import { roomRefusal } from './room.ts';

/** `<ferret>~<id>`, the name of one record in the state collections (the manifests' own spelling). */
const nameOf = (ferret: string, id: string): string => `${ferret}~${id}`;
const NOT_THERE = 'This file is not on this computer any more.';
const NO_FOLDER = 'This computer cannot take files in pieces right now. Try again in a minute, or send a smaller file.';
const GONE = 'This upload is not there any more. Send the file again.';
const DAMAGED = 'The file arrived damaged and was not kept. Send it again.';
const TROUBLE =
  'This computer could not finish checking the file just now. It keeps what it has and tries again by itself.';
const PAUSED = 'The relay is nearly full for today. This file waits and goes on by itself after the change of day.';
const PAUSED_UNKNOWN =
  'This computer could not read how much of the relay is used today, so files wait until the change of day to keep the chats working.';
/** While the daemon reads what it holds, or checks the file, the app asks again after this long. */
const BUSY_ASK_AGAIN_MS = 1000;
/** A check that met a fault of the disk tries again after this long. */
const RETRY_CHECK_MS = 30_000;

export interface UploadNeeds {
  readonly state: Pick<StatePort, 'read' | 'write' | 'list' | 'remove'>;
  /** The ferret's file door, or `undefined` when it cannot be reached (the ferret is gone, or this host takes no files in pieces). */
  readonly doorOf: (ferret: string) => Promise<FerretFileDoor | undefined>;
  readonly store: Pick<AttachmentStore, 'upload' | 'list' | 'lookup' | 'download'>;
  readonly nowMs: () => number;
  /** 32 random hex characters made by the daemon: an upload id is never taken from an app. */
  readonly randomHex: () => string;
  readonly pace: RelayPace;
  /** True only after a FINISHED purge of the ferret: only then do its notes and records go. A read that failed is not a purge. */
  readonly ferretPurged: (ferret: string) => Promise<boolean>;
  /** Runs `run` after `ms` (the kernel clock). */
  readonly later: (ms: number, run: () => void) => void;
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

const STORED_ALREADY = 'This file is already being stored. It stays in the files of this chat.';

/** What a check found out about the FILE (wrong size, wrong hash): it is damaged and not kept. Any other fault is the disk's. */
class Damaged extends Error {}

/** The name a person's file is shown and kept under: what they called it, without any folder before it. */
const personsName = (filename: string): string => basename(filename.replaceAll('\\', '/')).trim();

/**
 * THE UPLOAD DOOR'S WORK. An unfinished upload is a file in the ferret's own session folder at `uploads/<id>` (never in
 * `attachments/`, so the ferret never sees half a file) written by the kernel's `pieces`, and a small record in
 * Conversation's own state (so it goes on after a restart).
 *
 * ONE LINE PER UPLOAD: a piece, a finish, a cancel and a "how far" of one upload go one after the other, so a retry that
 * arrives while the first is still being written cannot pass the same `held`.
 *
 * The daemon hashes the bytes as the pieces come (they come in order); the app never sends a hash of the whole. `finish`
 * answers at once with `checking`; the check (the file on the disk against that hash, then the move onto its name) goes on in
 * the daemon and the app asks "how far" until it says `done` or says why not. Only a wrong size or a wrong hash is
 * "damaged"; any other fault keeps the bytes, says so in one sentence and tries again by itself. A restart in the middle
 * starts the check again; a restart in the middle of receiving first reads what is there (`reading`). Up to 32 MiB the
 * finished file is handed to the ordinary store, exactly as a one-request upload always was; above it the file is moved once
 * onto `attachments/large/<id>/<name>` and a note says what was sent, under the name the person gave it (the delivered name
 * is only for the path and the token).
 */
export class Uploads {
  /** The running hash of the bytes in order, per upload; lost on a restart and rebuilt from the disk when it is needed. */
  private readonly hashing = new Map<string, Hashing>();
  /** The background work in hand: reading what is there after a restart, and the check after `finish`. */
  private readonly rebuilding = new Map<string, Promise<void>>();
  private readonly checking = new Map<string, Promise<void>>();
  /** The line of each upload. */
  private readonly lanes = new Map<string, Promise<unknown>>();
  /** How far each upload is, as last told: the room check counts what the OTHERS still have to write. */
  private readonly known = new Map<string, number>();
  private readonly touched = new Map<string, number>();

  /** `smallBytes` is only for a test that must not write 33 MiB: the product's number is {@link SMALL_FILE_BYTES}. */
  constructor(
    private readonly needs: UploadNeeds,
    private readonly smallBytes: number = SMALL_FILE_BYTES,
  ) {}

  /** Runs `run` after everything already asked of this upload. */
  private async serial<T>(uploadId: string, run: () => Promise<T>): Promise<T> {
    const before = this.lanes.get(uploadId) ?? Promise.resolve();
    const mine = before.then(run, run);
    const tail = mine.catch(() => undefined);
    this.lanes.set(uploadId, tail);
    void tail.then(() => {
      if (this.lanes.get(uploadId) === tail) this.lanes.delete(uploadId);
    });
    return await mine;
  }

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

  /** What every running upload of this computer still has to write, except `except`; after a restart each is asked once. */
  private async reserved(except: string | undefined): Promise<number> {
    let total = 0;
    for (const name of await this.needs.state.list(ATTACHMENT_UPLOAD_STATE)) {
      const read = await this.needs.state.read(ATTACHMENT_UPLOAD_STATE, name);
      if (!read.ok || read.value === undefined || read.value.uploadId === except || read.value.phase !== 'receiving')
        continue;
      let held = this.known.get(read.value.uploadId);
      if (held === undefined) {
        const door = await this.needs.doorOf(name.slice(0, name.indexOf('~')));
        held = (await door?.held(read.value.uploadId).catch(() => undefined))?.size ?? 0;
        this.known.set(read.value.uploadId, held);
      }
      total += Math.max(0, read.value.size - held);
    }
    return total;
  }

  private async progress(
    ferret: string,
    record: UploadRecord,
    next: number,
    verdict?: PaceVerdict,
  ): Promise<UploadProgress> {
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
      return {
        ...base,
        state: 'checking',
        next: record.size,
        waitMs: BUSY_ASK_AGAIN_MS,
        ...(record.trouble === undefined ? {} : { note: record.trouble }),
      };
    const ready = next === 0 || this.hashing.get(record.uploadId)?.at === next;
    const paused = verdict?.paused;
    return {
      ...base,
      state: ready ? 'receiving' : 'reading',
      next,
      waitMs: ready ? (verdict?.waitMs ?? 0) : BUSY_ASK_AGAIN_MS,
      ...(paused === undefined
        ? {}
        : {
            pausedUntil: new Date(paused.resumeAtMs).toISOString() as Instant,
            note: paused.unknown ? PAUSED_UNKNOWN : PAUSED,
          }),
    };
  }

  /** Counts a piece that has arrived (first thing) and says when the next may come. A connection that is not the relay waits for nothing. */
  private async counted(carrier: Carrier, bytes: number): Promise<PaceVerdict | undefined> {
    return carrier === 'free' ? undefined : await this.needs.pace.take(bytes);
  }

  /** Counts a one-request upload or download that crossed the relay: counted, never refused; says the wait. */
  async countRequest(bytes: number): Promise<PaceVerdict> {
    return await this.needs.pace.take(bytes);
  }

  /** Asks to read `bytes` of a file over the relay: nothing has crossed yet, so it may be refused. Answers the wait. */
  async paceRead(carrier: Carrier, bytes: number): Promise<number> {
    if (carrier === 'free') return 0;
    const answer = await this.needs.pace.gate(bytes);
    if (answer.kind === 'go') return answer.waitMs;
    if (answer.kind === 'slow')
      throw refusal(429, 'Slow down: files go at a steady pace so the chats keep working.', 'pace', {
        retryAfterMs: answer.retryAfterMs,
      });
    throw refusal(429, answer.unknown ? PAUSED_UNKNOWN : PAUSED, 'upload_paused', {
      resumeAtMs: answer.resumeAtMs,
      pausedUntil: new Date(answer.resumeAtMs).toISOString(),
    });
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

  async begin(ferret: string, request: UploadBeginRequest, carrier: Carrier = 'free'): Promise<UploadProgress> {
    const answer = await this.beginNow(ferret, request);
    return carrier === 'relay' ? { ...answer, viaRelay: true } : answer;
  }

  private async beginNow(ferret: string, request: UploadBeginRequest): Promise<UploadProgress> {
    const door = await this.door(ferret);
    const filename = personsName(request.filename);
    if (filename === '' || filename === '.' || filename === '..')
      throw refusal(400, 'That file name cannot be used. Rename the file and send it again.', 'upload_invalid');
    // The same file chosen again (same name, size, first piece AND last-modified time) finds the upload it was and goes on
    // there. Anything else, a file changed further in included, is a new upload.
    for (const row of await this.records(ferret)) {
      if (
        row.filename !== filename ||
        row.size !== request.size ||
        row.first !== request.first ||
        row.modified !== request.modified
      )
        continue;
      const found = await this.serial(row.uploadId, async () => {
        const current = await this.record(ferret, row.uploadId).catch(() => undefined);
        if (current === undefined) return undefined;
        if (current.phase === 'failed') {
          await this.cancelNow(ferret, current.uploadId);
          return undefined;
        }
        if (current.phase === 'done') {
          // A large file the ferret MOVED away (into the project) is not there any more: this record must not answer "done" for a file
          // that is gone. It is forgotten (the file is left alone) and the same file sent again is a new upload.
          const there =
            current.size <= this.smallBytes ||
            current.done === undefined ||
            (await door.sizeOf(current.done, deliveredFilename(current.filename)).catch(() => undefined)) ===
              current.size;
          if (!there) {
            await this.cancelNow(ferret, current.uploadId);
            return undefined;
          }
          return await this.progress(ferret, current, current.size);
        }
        if (current.phase === 'receiving') {
          const held = await door.held(current.uploadId);
          if (held === undefined) {
            await this.cancelNow(ferret, current.uploadId);
            return undefined;
          }
          this.known.set(current.uploadId, held.size);
          await this.touch(ferret, current, true);
        }
        return await this.howNow(ferret, current.uploadId);
      });
      if (found !== undefined) return found;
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
      modified: request.modified,
      createdAt: new Date(this.needs.nowMs()).toISOString() as Instant,
      touchedMs: this.needs.nowMs(),
      phase: 'receiving',
    };
    if ((await door.begin(record.uploadId)) === 'exists')
      throw refusal(409, 'Try sending the file again.', 'upload_conflict');
    await this.save(ferret, record);
    this.known.set(record.uploadId, 0);
    this.hashing.set(record.uploadId, { hash: createHash('sha256'), at: 0 });
    const free = await door.freeBytes();
    return {
      ...(await this.progress(ferret, record, 0)),
      ...(free === undefined ? {} : { freeBytes: Math.max(0, free) }),
    };
  }

  private async touch(ferret: string, record: UploadRecord, force = false): Promise<void> {
    const now = this.needs.nowMs();
    if (!force && now - (this.touched.get(record.uploadId) ?? 0) < 60_000) return;
    this.touched.set(record.uploadId, now);
    await this.save(ferret, { ...record, touchedMs: now });
  }

  /** A piece. It is counted FIRST (it has crossed the relay whatever becomes of it) and never refused for the pace. */
  async piece(
    ferret: string,
    uploadId: string,
    request: UploadPieceRequest,
    carrier: Carrier,
  ): Promise<UploadProgress> {
    const verdict = await this.counted(carrier, Math.floor((request.base64.length * 3) / 4));
    return await this.serial(uploadId, async () => {
      const door = await this.door(ferret);
      const record = await this.record(ferret, uploadId);
      if (record.phase !== 'receiving') return await this.howNow(ferret, uploadId);
      const bytes = decode(request.base64);
      if (bytes.length === 0 || bytes.length > UPLOAD_PIECE_BYTES || request.offset + bytes.length > record.size)
        throw refusal(400, 'That piece does not fit the file. Send the file again.', 'upload_invalid');
      const held = (await door.held(uploadId))?.size;
      if (held === undefined) throw refusal(404, GONE, 'upload_not_found');
      this.known.set(uploadId, held);
      // A piece at the wrong place is answered with the right place; one that is already there changes nothing.
      if (request.offset > held || request.offset + bytes.length <= held)
        return await this.progress(ferret, record, held, verdict);
      // After a restart the daemon first reads what is there; until it has, no piece is taken.
      if (!this.hashReady(ferret, uploadId, held)) return await this.progress(ferret, record, held, verdict);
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
      return await this.progress(ferret, record, size, verdict);
    });
  }

  /** "How far": over the relay it also says whether files wait for the day (the app then asks only this, small, until it may go on). */
  async how(ferret: string, uploadId: string, carrier: Carrier = 'free'): Promise<UploadProgress> {
    const verdict = carrier === 'free' ? undefined : await this.needs.pace.status();
    return await this.serial(uploadId, async () => await this.howNow(ferret, uploadId, verdict));
  }

  /** "How far" inside the line of its upload. */
  private async howNow(ferret: string, uploadId: string, verdict?: PaceVerdict): Promise<UploadProgress> {
    const door = await this.door(ferret);
    const record = await this.record(ferret, uploadId);
    if (record.phase === 'done' || record.phase === 'failed') return await this.progress(ferret, record, record.size);
    if (record.phase === 'checking') {
      this.startCheck(ferret, record);
      return await this.progress(ferret, record, record.size);
    }
    const held = await door.held(uploadId);
    if (held === undefined) throw refusal(404, GONE, 'upload_not_found');
    this.known.set(uploadId, held.size);
    this.hashReady(ferret, uploadId, held.size);
    return await this.progress(ferret, record, held.size, verdict);
  }

  /** All bytes are here: answers at once with `checking`; the check goes on in the daemon. */
  async finish(ferret: string, uploadId: string): Promise<UploadProgress> {
    return await this.serial(uploadId, async () => {
      const door = await this.door(ferret);
      const record = await this.record(ferret, uploadId);
      if (record.phase !== 'receiving') return await this.howNow(ferret, uploadId);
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
      return await this.progress(ferret, checking, checking.size);
    });
  }

  private startCheck(ferret: string, record: UploadRecord): void {
    if (this.checking.has(record.uploadId)) return;
    const work = this.check(ferret, record)
      .catch(async (error: unknown) => {
        if (error instanceof Damaged) return await this.fail(ferret, record, DAMAGED).catch(() => undefined);
        // The store's own refusal (a name it will not keep, a kind it does not take) is about the file, not the disk.
        if (error instanceof ApiError && error.status >= 400 && error.status < 500)
          return await this.fail(ferret, record, error.status === 404 ? GONE : error.message).catch(() => undefined);
        // The store's own refusal as a typed error (a name it will not keep, a kind it does not take) is about the file too.
        if (error instanceof AttachmentError)
          return await this.fail(ferret, record, error.failure === 'not_found' ? GONE : error.message).catch(
            () => undefined,
          );
        // A fault that is not the file's: the bytes stay, one sentence says so, and the check tries again by itself.
        await this.trouble(ferret, record.uploadId).catch(() => undefined);
      })
      .finally(() => this.checking.delete(record.uploadId));
    this.checking.set(record.uploadId, work);
  }

  private async trouble(ferret: string, uploadId: string): Promise<void> {
    const latest = await this.record(ferret, uploadId);
    if (latest.phase !== 'checking') return;
    const kept = await this.save(ferret, { ...latest, trouble: TROUBLE });
    this.needs.later(RETRY_CHECK_MS, () => this.startCheck(ferret, kept));
  }

  private async fail(ferret: string, record: UploadRecord, sentence: string): Promise<void> {
    await (await this.needs.doorOf(ferret))?.abandon(record.uploadId).catch(() => undefined);
    this.hashing.delete(record.uploadId);
    const latest = await this.record(ferret, record.uploadId).catch(() => record);
    await this.save(ferret, { ...latest, phase: 'failed', failure: sentence, touchedMs: this.needs.nowMs() });
  }

  /** The note and the done record: what a finished large file leaves. Nothing here moves a file. */
  private async settle(ferret: string, record: UploadRecord, id: string): Promise<void> {
    if (record.size > this.smallBytes) {
      const note: LargeFileNote = {
        format: 1,
        id: id as LargeFileNote['id'],
        filename: record.filename,
        mime: record.mime,
        size: record.size,
        sha256: id.slice(4),
        createdAt: new Date(this.needs.nowMs()).toISOString() as Instant,
      };
      // An earlier note stands only while ITS file is there: when the ferret moved it away, the same bytes may arrive under another
      // name, and the note must point at the file that is on the disk now.
      const earlier = await this.needs.state.read(ATTACHMENT_LARGE_STATE, nameOf(ferret, id));
      const old = earlier.ok ? earlier.value : undefined;
      const door = await this.door(ferret);
      const stands =
        old !== undefined &&
        (await door.sizeOf(id, deliveredFilename(old.filename)).catch(() => undefined)) === old.size;
      if (!stands) await this.needs.state.write(ATTACHMENT_LARGE_STATE, note, nameOf(ferret, id));
    }
    this.hashing.delete(record.uploadId);
    const latest = await this.record(ferret, record.uploadId).catch(() => record);
    const { trouble: _trouble, ...rest } = latest;
    await this.save(ferret, { ...rest, phase: 'done', done: id, touchedMs: this.needs.nowMs() });
  }

  /** The check: the hash of what was received, the file on the disk against it, then the move onto its name. */
  private async check(ferret: string, first: UploadRecord): Promise<void> {
    const record = await this.record(ferret, first.uploadId);
    const door = await this.door(ferret);
    const name = deliveredFilename(record.filename);
    const held = await door.held(record.uploadId);
    if (held === undefined) {
      // A stop between the move and the note: the part is gone and the file stands at its place with the right size.
      if (record.landed !== undefined && (await door.sizeOf(record.landed, name)) === record.size)
        return await this.settle(ferret, record, record.landed);
      return await this.fail(ferret, record, GONE);
    }
    if (held.size !== record.size) throw new Damaged();
    // After a restart the hash is read from what is on the disk first (the same reading `reading` shows while it runs).
    if (this.hashing.get(record.uploadId)?.at !== record.size) {
      this.hashing.delete(record.uploadId);
      await this.rebuild(ferret, record.uploadId, record.size);
    }
    const running = this.hashing.get(record.uploadId);
    if (running === undefined || running.at !== record.size)
      throw new Error('the hash could not be read from the disk yet');
    const sha256 = running.hash.copy().digest('hex');
    const id = `att_${sha256}`;
    if (record.size <= this.smallBytes) {
      const whole = new Uint8Array(record.size);
      for (let at = 0; at < record.size; at += READ_RANGE_BYTES)
        whole.set(await door.readPart(record.uploadId, at, Math.min(READ_RANGE_BYTES, record.size - at)), at);
      // The file on the disk must still be what was hashed.
      if (createHash('sha256').update(whole).digest('hex') !== sha256) throw new Damaged();
      await this.needs.store.upload(ferret, { filename: record.filename, mime: record.mime, bytes: whole });
      await door.abandon(record.uploadId);
      return await this.settle(ferret, record, id);
    }
    // The id is written BEFORE the move: a stop after it leaves the file at its place and this record to say which.
    const landing = await this.save(ferret, { ...record, landed: id });
    let moved: 'published' | 'exists';
    try {
      moved = await door.finish(landing.uploadId, id, name, { size: record.size, sha256 });
    } catch (error) {
      // The kernel says `changed` for a wrong size or a wrong hash; any other fault is the disk's, not the file's.
      if ((error as { refusal?: string }).refusal === 'changed') throw new Damaged();
      throw error;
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
    await this.settle(ferret, landing, id);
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
    await this.serial(uploadId, async () => {
      const read = await this.needs.state.read(ATTACHMENT_UPLOAD_STATE, nameOf(ferret, uploadId));
      // A check in hand ends by itself and the file is then stored: Cancel cannot take it back, and says so.
      if (read.ok && read.value?.phase === 'checking' && this.checking.has(uploadId))
        throw refusal(409, STORED_ALREADY, 'upload_stored');
      await this.cancelNow(ferret, uploadId);
    });
  }

  private async cancelNow(ferret: string, uploadId: string): Promise<void> {
    const read = await this.needs.state.read(ATTACHMENT_UPLOAD_STATE, nameOf(ferret, uploadId));
    if (!(read.ok && read.value?.phase === 'done'))
      await (await this.needs.doorOf(ferret))?.abandon(uploadId).catch(() => undefined);
    await this.needs.state.remove(ATTACHMENT_UPLOAD_STATE, nameOf(ferret, uploadId));
    this.hashing.delete(uploadId);
    this.known.delete(uploadId);
    this.touched.delete(uploadId);
  }

  /**
   * Removes every upload with no piece for {@link UPLOAD_IDLE_MS} (a finished or failed record goes the same way), and the
   * notes and records of a ferret that is not there any more (it was purged; its session folder, and the unfinished files in
   * it, went with it).
   */
  async sweep(): Promise<number> {
    let removed = 0;
    for (const name of await this.needs.state.list(ATTACHMENT_UPLOAD_STATE)) {
      const read = await this.needs.state.read(ATTACHMENT_UPLOAD_STATE, name);
      if (!read.ok || read.value === undefined) continue;
      const ferret = name.slice(0, name.indexOf('~'));
      const gone = await this.needs.ferretPurged(ferret);
      if (
        !gone &&
        (this.needs.nowMs() - read.value.touchedMs < UPLOAD_IDLE_MS || this.checking.has(read.value.uploadId))
      )
        continue;
      await this.cancelNow(ferret, read.value.uploadId).catch(() => undefined);
      removed += 1;
    }
    for (const name of await this.needs.state.list(ATTACHMENT_LARGE_STATE)) {
      if (!(await this.needs.ferretPurged(name.slice(0, name.indexOf('~'))))) continue;
      await this.needs.state.remove(ATTACHMENT_LARGE_STATE, name).catch(() => undefined);
      removed += 1;
    }
    return removed;
  }

  /** Every file of the ferret, newest first: what was sent, whatever its size, under the name the person gave it. */
  async list(ferret: string): Promise<readonly StoredFile[]> {
    // Asked for only when there is a large file to look for: the door is a writer's, and asking for it brings an archived ferret back.
    let door: Awaited<ReturnType<typeof this.needs.doorOf>> | null = null;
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
      door = door === null ? await this.needs.doorOf(ferret) : door;
      const present =
        door !== undefined &&
        (await door.sizeOf(note.id, deliveredFilename(note.filename)).catch(() => undefined)) !== undefined;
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
    const view = await this.lookup(ferret, id);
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
          bytes: await door.readLarge(id, deliveredFilename(note.value.filename), offset, want),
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

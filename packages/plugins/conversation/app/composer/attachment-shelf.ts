/**
 * THE SHELF OF A CHAT'S PENDING FILES. The files a person added to the message box of ONE chat, what each is doing (waiting for a
 * slot, going up with its progress, ready, failed, put aside for the outbox) and the queue behind them.
 *
 * It lives OUTSIDE the box, one shelf per chat (`scopeKey`) in a module-level map, so leaving a chat changes nothing: the upload
 * goes on, and coming back shows the chip with its progress, also for a file that was ready but not sent. Only these forget:
 *
 *   - a send that was taken ({@link AttachmentShelf.clear}: that chat's shelf),
 *   - Cancel on a chip ({@link AttachmentShelf.remove}: that file, and the computer forgets the upload),
 *   - a machine that is not paired any more ({@link forgetAttachmentShelves}: every shelf of it, stopped).
 *
 * At most {@link MAX_CONCURRENT_UPLOADS} files go up at once PER MACHINE, whichever chat they belong to: the limit is the
 * connection's, and a connection is the machine's. An empty shelf nobody watches leaves the map.
 *
 * The upload door is told nothing new: a shelf only calls the uploader it was given, with the same hooks as before.
 */

import type { AttachmentView } from '../../contract/index.ts';
import {
  attachmentErrorCopy,
  attachmentErrorMessage,
  DEVICE_WAIT_BYTES,
  isImageMime,
  isTransientUploadFailure,
  UPLOAD_DEFERRED_COPY,
  UPLOAD_QUEUED_COPY,
  uploadRetryingCopy,
  validateAttachmentFile,
} from './attachments.ts';
import type { PendingAttachment } from './pending-attachments.tsx';
import { UPLOAD_CANCEL, type UploadHooks, uploadNote } from './upload-pieces.ts';
import { announceFilesChanged } from '../files/stored-files.ts';

/**
 * Uploads one file to the ferret this composer belongs to. A file above 4 MiB goes in pieces and tells the chip how far it is
 * (`hooks.progress`); `hooks.signal` ends it and removes what the computer kept (Cancel).
 */
export type ComposerAttachmentUploader = (file: File, hooks?: UploadHooks) => Promise<AttachmentView>;

/** How the shelf waits between attempts; injected so a test does not sleep. */
export type RetryWait = (milliseconds: number) => Promise<void>;

/** Said on a file above 20 MiB while the device has no connection: it is not copied anywhere, it waits here. */
export const WAITING_FOR_CONNECTION_COPY = 'waiting for the connection';

/** Uploads in flight at once on one machine; the rest wait, in the order they were added. */
export const MAX_CONCURRENT_UPLOADS = 3;

/** Attempts per file, the first included, before a transient failure is shown as a failure. */
export const UPLOAD_ATTEMPTS = 4;

/** The wait before attempt `n + 1`: long enough for a phone to find its connection again. */
export const UPLOAD_RETRY_DELAYS_MS: readonly number[] = [1_000, 3_000, 8_000];

const sleep: RetryWait = async milliseconds => await new Promise(resolve => setTimeout(resolve, milliseconds));

/** Whether the browser itself says there is no network; a renderer with no `navigator` is taken at its word as online. */
const browserOffline = (): boolean => typeof navigator !== 'undefined' && navigator.onLine === false;

/** Object URLs are a browser facility; a renderer with none previews nothing rather than failing. */
const previewUrl = (file: File): string | undefined => {
  if (!isImageMime(file.type) || typeof URL.createObjectURL !== 'function') return undefined;
  return URL.createObjectURL(file);
};

const revoke = (entry: PendingAttachment): void => {
  if (entry.objectUrl !== undefined && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(entry.objectUrl);
};

/** What a shelf needs from the box that is looking at it now; the last box to look sets it, and it stays when nobody does. */
export interface ShelfConfig {
  readonly upload: ComposerAttachmentUploader | undefined;
  readonly wait: RetryWait;
  /** Whether a file may wait for the connection instead of failing: true only beside a device outbox. */
  readonly defer: boolean;
  readonly offline: () => boolean;
}

/** The uploads of one machine: how many are in flight, and the shelves that have files waiting for a slot. */
class Pool {
  running = 0;
  readonly waiting = new Set<AttachmentShelf>();
  wake(): void {
    for (const shelf of [...this.waiting]) shelf.pump();
  }
}

const pools = new Map<string, Pool>();
const shelves = new Map<string, AttachmentShelf>();

/** The machine a chat key belongs to: the first part of the key the composer builds (`[daemon, ferret]`), else the key. */
const machineOf = (key: string): string => {
  try {
    const parsed: unknown = JSON.parse(key);
    if (Array.isArray(parsed) && typeof parsed[0] === 'string') return parsed[0];
  } catch {
    // a key that is not the composer's own: it is its own machine
  }
  return key;
};

export class AttachmentShelf {
  private entries: readonly PendingAttachment[] = [];
  private readonly listeners = new Set<() => void>();
  private queue: PendingAttachment[] = [];
  private gone = new Set<string>();
  private cancels = new Map<string, AbortController>();
  private sequence = 0;
  /** Bumped by every clear, so an upload that outlives it cannot write into what came after. */
  private generation = 0;
  private config: ShelfConfig = { upload: undefined, wait: sleep, defer: false, offline: browserOffline };

  constructor(
    readonly key: string,
    private readonly pool: Pool,
  ) {}

  configure(config: ShelfConfig): void {
    this.config = config;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    // An empty shelf leaves the map when its last watcher goes; the same watcher coming back (React does, in strict mode) puts it back.
    if (!shelves.has(this.key)) shelves.set(this.key, this);
    return () => {
      this.listeners.delete(listener);
      this.leaveWhenEmpty();
    };
  };

  readonly snapshot = (): readonly PendingAttachment[] => this.entries;

  private set(next: readonly PendingAttachment[]): void {
    this.entries = next;
    for (const listener of [...this.listeners]) listener();
    this.leaveWhenEmpty();
  }

  private change(update: (current: readonly PendingAttachment[]) => readonly PendingAttachment[]): void {
    this.set(update(this.entries));
  }

  /** An empty shelf nobody is looking at leaves the map. */
  private leaveWhenEmpty(): void {
    if (this.entries.length === 0 && this.listeners.size === 0 && shelves.get(this.key) === this)
      shelves.delete(this.key);
  }

  private patch(localId: string, next: Partial<PendingAttachment>): void {
    this.change(current => current.map(entry => (entry.localId === localId ? { ...entry, ...next } : entry)));
  }

  private settle(localId: string, next: Partial<PendingAttachment>): void {
    this.change(current =>
      current.map(entry => {
        if (entry.localId !== localId) return entry;
        const { note: _note, error: _error, ...rest } = entry;
        return { ...rest, ...next };
      }),
    );
  }

  private async attempt(entry: PendingAttachment, uploader: ComposerAttachmentUploader, epoch: number): Promise<void> {
    const current = (): boolean => epoch === this.generation && !this.gone.has(entry.localId);
    const { wait, defer, offline } = this.config;
    for (let tried = 1; ; tried += 1) {
      if (!current()) return;
      // A file that waited for a slot stops saying so the moment it starts.
      if (tried === 1) this.settle(entry.localId, {});
      // A file above 20 MiB is never copied into the device's storage: without a connection it waits here, and says so.
      const large = entry.file.size > DEVICE_WAIT_BYTES;
      if (large && offline()) {
        this.patch(entry.localId, { note: WAITING_FOR_CONNECTION_COPY });
        while (offline() && current()) await wait(3_000);
        if (!current()) return;
        this.settle(entry.localId, {});
      }
      if (defer && !large && offline()) {
        this.settle(entry.localId, { status: 'deferred', note: UPLOAD_DEFERRED_COPY });
        return;
      }
      const cancel = new AbortController();
      this.cancels.set(entry.localId, cancel);
      try {
        const view = await uploader(entry.file, {
          signal: cancel.signal,
          wait,
          progress: report => {
            if (current()) this.patch(entry.localId, { note: uploadNote(report) });
          },
        });
        announceFilesChanged();
        if (current()) this.settle(entry.localId, { status: 'ready', view });
        return;
      } catch (error) {
        if (!current()) return;
        const transient = isTransientUploadFailure(error);
        if (defer && !large && transient && (tried >= UPLOAD_ATTEMPTS || offline())) {
          this.settle(entry.localId, { status: 'deferred', note: UPLOAD_DEFERRED_COPY });
          return;
        }
        if (tried >= UPLOAD_ATTEMPTS || !transient) {
          this.settle(entry.localId, { status: 'failed', error: attachmentErrorMessage(error) });
          return;
        }
        this.patch(entry.localId, { note: uploadRetryingCopy(tried + 1, UPLOAD_ATTEMPTS) });
        await wait(UPLOAD_RETRY_DELAYS_MS[tried - 1] ?? UPLOAD_RETRY_DELAYS_MS.at(-1) ?? 0);
      } finally {
        this.cancels.delete(entry.localId);
      }
    }
  }

  /** Starts what waits, as far as the machine's slots go. Called by the pool whenever a slot frees. */
  pump(): void {
    const upload = this.config.upload;
    if (upload === undefined) return;
    while (this.pool.running < MAX_CONCURRENT_UPLOADS) {
      const next = this.queue.shift();
      if (next === undefined) {
        this.pool.waiting.delete(this);
        return;
      }
      if (this.gone.has(next.localId)) continue;
      this.pool.running += 1;
      const epoch = this.generation;
      void this.attempt(next, upload, epoch).finally(() => {
        // The slot is the machine's whoever the file belonged to: it is always given back, and the next in line is woken.
        this.pool.running -= 1;
        this.pool.wake();
      });
    }
  }

  private start(entry: PendingAttachment): void {
    if (this.config.upload === undefined) return;
    this.queue.push(entry);
    this.pool.waiting.add(this);
    if (this.pool.running >= MAX_CONCURRENT_UPLOADS) this.patch(entry.localId, { note: UPLOAD_QUEUED_COPY });
    this.pump();
  }

  readonly add = (files: Iterable<File>): void => {
    const added: PendingAttachment[] = [];
    for (const file of files) {
      this.sequence += 1;
      const localId = `local-${this.sequence}`;
      const refusal = validateAttachmentFile(file);
      const objectUrl = refusal === null ? previewUrl(file) : undefined;
      added.push({
        localId,
        file,
        ...(objectUrl === undefined ? {} : { objectUrl }),
        ...(refusal === null
          ? { status: 'uploading' as const }
          : { status: 'failed' as const, error: attachmentErrorCopy(refusal) }),
      });
    }
    this.change(current => [...current, ...added]);
    for (const entry of added) if (entry.status === 'uploading') this.start(entry);
  };

  /** Cancel: the file leaves the shelf, and a running upload is told to stop and the computer to forget it. */
  readonly remove = (entry: PendingAttachment): void => {
    revoke(entry);
    this.gone.add(entry.localId);
    this.cancels.get(entry.localId)?.abort(UPLOAD_CANCEL);
    this.change(current => current.filter(candidate => candidate.localId !== entry.localId));
  };

  readonly retry = (entry: PendingAttachment): void => {
    this.change(current =>
      current.map(candidate => {
        if (candidate.localId !== entry.localId) return candidate;
        const { error: _error, note: _note, ...rest } = candidate;
        return { ...rest, status: 'uploading' as const };
      }),
    );
    this.start(entry);
  };

  /** A send was taken: exactly the files that went with it leave the shelf (a file added since stays). Nothing is cancelled. */
  readonly release = (sent: readonly PendingAttachment[]): void => {
    const gone = new Set(sent.map(entry => entry.localId));
    for (const entry of this.entries) if (gone.has(entry.localId)) revoke(entry);
    this.change(current => current.filter(entry => !gone.has(entry.localId)));
  };

  /** Forgets every file of this chat: a send that was taken, or the machine's unpairing. A running upload stops; the computer keeps it. */
  readonly clear = (): void => {
    for (const entry of this.entries) revoke(entry);
    for (const cancel of this.cancels.values()) cancel.abort('leave');
    this.cancels = new Map();
    this.generation += 1;
    this.queue = [];
    this.gone = new Set();
    this.pool.waiting.delete(this);
    this.set([]);
  };
}

/** The shelf of a chat, made when it is first asked for. */
export function shelfFor(key: string): AttachmentShelf {
  const held = shelves.get(key);
  if (held !== undefined) return held;
  const machine = machineOf(key);
  let pool = pools.get(machine);
  if (pool === undefined) {
    pool = new Pool();
    pools.set(machine, pool);
  }
  const made = new AttachmentShelf(key, pool);
  shelves.set(key, made);
  return made;
}

/** A machine that is not paired any more: every shelf of it is stopped and gone. */
export function forgetAttachmentShelves(machine?: string): void {
  for (const [key, shelf] of [...shelves]) {
    if (machine !== undefined && machineOf(key) !== machine) continue;
    shelf.clear();
    shelves.delete(key);
  }
  if (machine === undefined) pools.clear();
  else pools.delete(machine);
}

/** How many shelves are held (a test's, and the map's own honesty: an empty shelf nobody watches leaves). */
export const shelfCount = (): number => shelves.size;

/**
 * THE COMPOSER'S PENDING FILES — what ＋, a drop and a paste add, and what a send names.
 *
 * Each file is uploaded the moment it is added, so by the time the reader presses send the daemon
 * already holds it and the send only names ids. A file the browser can already tell is unusable — empty,
 * too large, a type nothing reads — is refused locally with the curated copy and never travels.
 *
 * AT MOST {@link MAX_CONCURRENT_UPLOADS} GO AT ONCE, and the rest wait their turn. Twenty-one phone
 * photos used to start together: twenty-one base64 copies in the tab's memory, all queued on one
 * connection, so the first drop failed every one of them. A failure a moment can change — a dropped
 * connection, a busy machine — is tried again on its own, {@link UPLOAD_ATTEMPTS} times in all, and
 * the chip says so while it waits; only what is still failing after that asks the reader to act.
 *
 * OFFLINE, A FILE IS DEFERRED, NOT FAILED — when the composer has a device outbox to hand it to. A browser that
 * already knows it is offline does not try at all, and a connection failure that outlasts the retries settles
 * the same way: the chip says it uploads when the connection is back, the message can be sent, and the outbox
 * uploads the file before the send once the machine answers. Without an outbox there is nowhere to keep it, so
 * it fails as before.
 *
 * Image previews are object URLs, and every one is revoked when its file leaves: on remove, on a
 * successful send, on a ferret change and on unmount. A leaked object URL is a leaked copy of the
 * file in this tab's memory.
 */

import type { AttachmentView } from '../../contract/index.ts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { announceFilesChanged } from '../files/stored-files.ts';
import { UPLOAD_CANCEL, type UploadHooks, uploadNote } from './upload-pieces.ts';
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

/**
 * Uploads one file to the ferret this composer belongs to. A file above 20 MiB goes in pieces and tells the chip how far it is
 * (`hooks.progress`); `hooks.signal` ends it and removes what the computer kept (Cancel).
 */
export type ComposerAttachmentUploader = (file: File, hooks?: UploadHooks) => Promise<AttachmentView>;

/** Said on a file above 20 MiB while the device has no connection: it is not copied anywhere, it waits here. */
export const WAITING_FOR_CONNECTION_COPY = 'waiting for the connection';

/** Uploads in flight at once; the rest wait, in the order they were added. */
export const MAX_CONCURRENT_UPLOADS = 3;

/** Attempts per file, the first included, before a transient failure is shown as a failure. */
export const UPLOAD_ATTEMPTS = 4;

/** The wait before attempt `n + 1`: long enough for a phone to find its connection again. */
export const UPLOAD_RETRY_DELAYS_MS: readonly number[] = [1_000, 3_000, 8_000];

/** How the hook waits between attempts; injected so a test does not sleep. */
export type RetryWait = (milliseconds: number) => Promise<void>;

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

interface ComposerAttachments {
  readonly entries: readonly PendingAttachment[];
  /** Ids of every file the daemon has accepted, in the order they were added. */
  readonly readyIds: readonly string[];
  /** A file is still uploading, so a send now would name an incomplete set. */
  readonly uploading: boolean;
  /** Files that did not reach the daemon: a send now would leave them out of the message without a word. */
  readonly failed: readonly PendingAttachment[];
  /** Files waiting for the connection, to be handed to the outbox with the message. */
  readonly deferred: readonly PendingAttachment[];
  readonly add: (files: Iterable<File>) => void;
  readonly remove: (entry: PendingAttachment) => void;
  readonly retry: (entry: PendingAttachment) => void;
  /** Forget every file — after a successful send, or when the ferret changes. */
  readonly clear: () => void;
}

export function useComposerAttachments(
  upload: ComposerAttachmentUploader | undefined,
  scopeKey: string,
  wait: RetryWait = sleep,
  /** Whether a file may wait for the connection instead of failing: true only beside a device outbox. */
  defer = false,
  offline: () => boolean = browserOffline,
) {
  const [entries, setEntries] = useState<readonly PendingAttachment[]>([]);
  const live = useRef(entries);
  live.current = entries;
  const sequence = useRef(0);
  /** Files waiting for a slot, oldest first, and how many slots are taken. */
  const queue = useRef<PendingAttachment[]>([]);
  const running = useRef(0);
  /** Bumped by every reset, so an upload that outlives its scope cannot write into the next one. */
  const generation = useRef(0);
  /** Files removed or reset away; an upload still running for one is not retried and not reported. */
  const gone = useRef(new Set<string>());
  /** One per running upload: Remove on a chip that is still sending is Cancel, and the computer forgets the file. */
  const cancels = useRef(new Map<string, AbortController>());

  const patch = useCallback((localId: string, next: Partial<PendingAttachment>) => {
    setEntries(current => current.map(entry => (entry.localId === localId ? { ...entry, ...next } : entry)));
  }, []);

  const settle = useCallback(
    (localId: string, next: Partial<PendingAttachment>) =>
      setEntries(current =>
        current.map(entry => {
          if (entry.localId !== localId) return entry;
          const { note: _note, error: _error, ...rest } = entry;
          return { ...rest, ...next };
        }),
      ),
    [],
  );

  const attempt = useCallback(
    async (entry: PendingAttachment, uploader: ComposerAttachmentUploader, epoch: number): Promise<void> => {
      const current = (): boolean => epoch === generation.current && !gone.current.has(entry.localId);
      for (let tried = 1; ; tried += 1) {
        if (!current()) return;
        // A file that waited for a slot stops saying so the moment it starts.
        if (tried === 1) settle(entry.localId, {});
        // A file above 20 MiB is never copied into the device's storage: without a connection it waits here, and says so.
        const large = entry.file.size > DEVICE_WAIT_BYTES;
        if (large && offline()) {
          patch(entry.localId, { note: WAITING_FOR_CONNECTION_COPY });
          while (offline() && current()) await wait(3_000);
          if (!current()) return;
          settle(entry.localId, {});
        }
        if (defer && !large && offline()) {
          settle(entry.localId, { status: 'deferred', note: UPLOAD_DEFERRED_COPY });
          return;
        }
        const cancel = new AbortController();
        cancels.current.set(entry.localId, cancel);
        try {
          const view = await uploader(entry.file, {
            signal: cancel.signal,
            wait,
            progress: report => {
              if (current()) patch(entry.localId, { note: uploadNote(report) });
            },
          });
          announceFilesChanged();
          if (current()) settle(entry.localId, { status: 'ready', view });
          return;
        } catch (error) {
          if (!current()) return;
          const transient = isTransientUploadFailure(error);
          if (defer && !large && transient && (tried >= UPLOAD_ATTEMPTS || offline())) {
            settle(entry.localId, { status: 'deferred', note: UPLOAD_DEFERRED_COPY });
            return;
          }
          if (tried >= UPLOAD_ATTEMPTS || !transient) {
            settle(entry.localId, { status: 'failed', error: attachmentErrorMessage(error) });
            return;
          }
          patch(entry.localId, { note: uploadRetryingCopy(tried + 1, UPLOAD_ATTEMPTS) });
          await wait(UPLOAD_RETRY_DELAYS_MS[tried - 1] ?? UPLOAD_RETRY_DELAYS_MS.at(-1) ?? 0);
        } finally {
          cancels.current.delete(entry.localId);
        }
      }
    },
    [defer, offline, patch, settle, wait],
  );

  const pump = useCallback(() => {
    if (upload === undefined) return;
    while (running.current < MAX_CONCURRENT_UPLOADS) {
      const next = queue.current.shift();
      if (next === undefined) return;
      if (gone.current.has(next.localId)) continue;
      running.current += 1;
      const epoch = generation.current;
      void attempt(next, upload, epoch).finally(() => {
        // A slot freed by an upload from before a reset belongs to nothing any more.
        if (epoch !== generation.current) return;
        running.current -= 1;
        pump();
      });
    }
  }, [attempt, upload]);

  const start = useCallback(
    (entry: PendingAttachment) => {
      if (upload === undefined) return;
      queue.current.push(entry);
      if (running.current >= MAX_CONCURRENT_UPLOADS) patch(entry.localId, { note: UPLOAD_QUEUED_COPY });
      pump();
    },
    [patch, pump, upload],
  );

  const add = useCallback(
    (files: Iterable<File>) => {
      const added: PendingAttachment[] = [];
      for (const file of files) {
        sequence.current += 1;
        const localId = `local-${sequence.current}`;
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
      setEntries(current => [...current, ...added]);
      for (const entry of added) if (entry.status === 'uploading') start(entry);
    },
    [start],
  );

  const remove = useCallback((entry: PendingAttachment) => {
    revoke(entry);
    gone.current.add(entry.localId);
    cancels.current.get(entry.localId)?.abort(UPLOAD_CANCEL);
    setEntries(current => current.filter(candidate => candidate.localId !== entry.localId));
  }, []);

  const retry = useCallback(
    (entry: PendingAttachment) => {
      setEntries(current =>
        current.map(candidate => {
          if (candidate.localId !== entry.localId) return candidate;
          const { error: _error, note: _note, ...rest } = candidate;
          return { ...rest, status: 'uploading' as const };
        }),
      );
      start(entry);
    },
    [start],
  );

  const clear = useCallback(() => {
    for (const entry of live.current) revoke(entry);
    // Leaving the chat stops the sending but does not tell the computer to forget it: chosen again, the file goes on where it was.
    for (const cancel of cancels.current.values()) cancel.abort('leave');
    cancels.current = new Map();
    generation.current += 1;
    queue.current = [];
    running.current = 0;
    gone.current = new Set();
    setEntries([]);
  }, []);

  // A ferret change takes the pending files with it: they were uploaded to the PREVIOUS ferret, and
  // a send on this one could not name them. The scope key is the reset trigger, not an input.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scopeKey is the reset trigger
  useEffect(() => clear, [clear, scopeKey]);

  const readyIds = entries.flatMap(entry =>
    entry.status === 'ready' && entry.view !== undefined ? [entry.view.id] : [],
  );
  return {
    entries,
    readyIds,
    uploading: entries.some(entry => entry.status === 'uploading'),
    failed: entries.filter(entry => entry.status === 'failed'),
    deferred: entries.filter(entry => entry.status === 'deferred'),
    add,
    remove,
    retry,
    clear,
  } satisfies ComposerAttachments;
}

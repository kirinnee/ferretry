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
 * THE FILES ARE NOT THE BOX'S: they sit on a shelf per chat (`attachment-shelf.ts`), so leaving a chat and coming back finds the
 * same chips, with their progress, and an upload in the middle goes on. This hook only reads the shelf of its own chat and hands
 * the shelf the uploader to use.
 *
 * Image previews are object URLs, and every one is revoked when its file leaves the shelf: on Cancel, on a send that was taken and
 * when the machine is unpaired. A leaked object URL is a leaked copy of the file in this tab's memory.
 */

import { useMemo, useSyncExternalStore } from 'react';
import { type ComposerAttachmentUploader, type RetryWait, shelfFor } from './attachment-shelf.ts';
import type { PendingAttachment } from './pending-attachments.tsx';

export {
  type ComposerAttachmentUploader,
  MAX_CONCURRENT_UPLOADS,
  type RetryWait,
  UPLOAD_ATTEMPTS,
  UPLOAD_RETRY_DELAYS_MS,
  WAITING_FOR_CONNECTION_COPY,
} from './attachment-shelf.ts';

/** Whether the browser itself says there is no network; a renderer with no `navigator` is taken at its word as online. */
const browserOffline = (): boolean => typeof navigator !== 'undefined' && navigator.onLine === false;

const sleep: RetryWait = async milliseconds => await new Promise(resolve => setTimeout(resolve, milliseconds));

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
  /** Forget this chat's files — the machine is not paired any more. Leaving the chat forgets nothing. */
  readonly clear: () => void;
  /** A send was taken from the chat `key`, shown or not: its files, and only those, leave that chat's shelf. */
  readonly release: (key: string, sent: readonly PendingAttachment[]) => void;
}

export function useComposerAttachments(
  upload: ComposerAttachmentUploader | undefined,
  scopeKey: string,
  wait: RetryWait = sleep,
  /** Whether a file may wait for the connection instead of failing: true only beside a device outbox. */
  defer = false,
  offline: () => boolean = browserOffline,
) {
  const shelf = shelfFor(scopeKey);
  // The shelf uses what the box that looks at it now gives it; it keeps that when nobody looks.
  shelf.configure({ upload, wait, defer, offline });
  const entries = useSyncExternalStore(shelf.subscribe, shelf.snapshot, shelf.snapshot);
  return useMemo(
    () =>
      ({
        entries,
        readyIds: entries.flatMap(entry =>
          entry.status === 'ready' && entry.view !== undefined ? [entry.view.id] : [],
        ),
        uploading: entries.some(entry => entry.status === 'uploading'),
        failed: entries.filter(entry => entry.status === 'failed'),
        deferred: entries.filter(entry => entry.status === 'deferred'),
        add: shelf.add,
        remove: shelf.remove,
        retry: shelf.retry,
        clear: shelf.clear,
        release: (key: string, sent: readonly PendingAttachment[]) => shelfFor(key).release(sent),
      }) satisfies ComposerAttachments,
    [entries, shelf],
  );
}

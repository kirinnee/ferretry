/**
 * WHAT CONVERSATION PROVIDES TO ITS OWN `%attachment:<id>/<name>` (`conversation.reference-proof.attachment`,
 * docs/reference-standard.md §6): is that file in this chat's own list of stored files?
 *
 * The list is a COMPLETE enumeration of what the ferret was sent (the daemon's note of a file above 32 MiB stays even when the
 * file is gone, and says so), so a token whose file the list lacks, or lists as not on this computer, is a struck-through chip
 * that says "This file is not on this computer". It is a tombstone only from a read that STARTED after the token was named
 * (`createListedProof`), and the list is read again when a file was added on this device or the feed comes back.
 *
 * The chip carries the file's own NAME (`title`), proved by this list. A press shows the file beside the chat
 * (`file-viewer-host.tsx`); a file that is gone since the paint opens nothing.
 */

import { createListedProof, type ReferenceProof, whenFeedReturns } from '@ferretry/app';
import { deliveredFilename } from '@ferretry/core-mailbox/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import type { StoredFile } from '../../contract/index.ts';
import { openFileViewer } from './file-viewer-store.ts';
import { keyIsWholeId, listStoredFiles, onFilesChanged, storedFileOfKey } from './stored-files.ts';
import { plainName } from '../../contract/stored-file-names.ts';

/**
 * What the chip shows: the name the TOKEN wrote (a message may call the same content by another number than the store's first name of
 * it), without its number; the store's own spelling of it when the token only spelled that name the delivered way.
 */
const titleOf = (file: StoredFile, key: string): string => {
  const written = plainName(key.slice(key.indexOf('/') + 1));
  return plainName(deliveredFilename(file.filename)) === written ? plainName(file.filename) : written;
};

export const attachmentProof = (
  client: PluginClient,
  daemon: string,
  show: typeof openFileViewer = openFileViewer,
): ReferenceProof => {
  const held = new Map<string, readonly StoredFile[]>();
  const watched = new Map<string, number>();
  const fileOf = (ferret: string | undefined, key: string): StoredFile | undefined =>
    ferret === undefined ? undefined : storedFileOfKey(held.get(ferret) ?? [], key);
  const listed = createListedProof<readonly StoredFile[]>({
    read: async (ferret, quiet) => {
      const list = await listStoredFiles(client, ferret, undefined, quiet);
      held.set(ferret, list);
      return list;
    },
    judge: (list, _ferret, key) => {
      const found = storedFileOfKey(list, key);
      if (found !== undefined) return found.present ? 'open' : 'absent';
      // A whole id the complete list lacks is gone; a short start that fits none, or two, proves nothing (it stays as written).
      return keyIsWholeId(key) ? 'absent' : 'unknown';
    },
    changes: onChange =>
      onFilesChanged(() => {
        for (const ferret of watched.keys()) onChange(ferret);
      }),
    live: whenFeedReturns(client.feed),
  });
  return {
    scope: 'ferret',
    subscribe: listed.subscribe,
    watch: scope => {
      const ferret = scope.ferret;
      if (ferret !== undefined) watched.set(ferret, (watched.get(ferret) ?? 0) + 1);
      const stop = listed.watch(scope);
      return () => {
        stop();
        if (ferret === undefined) return;
        const left = (watched.get(ferret) ?? 1) - 1;
        if (left <= 0) watched.delete(ferret);
        else watched.set(ferret, left);
      };
    },
    want: listed.want,
    prove: (key, scope) => {
      const state = listed.state(key, scope);
      if (state === undefined) return undefined;
      const file = fileOf(scope.ferret, key);
      return { key, state, ...(file === undefined ? {} : { title: titleOf(file, key) }) };
    },
    open: (key, scope) => {
      const ferret = scope.ferret;
      if (ferret === undefined) return;
      void listed.reread(scope).then(() => {
        const file = fileOf(ferret, key);
        if (file?.present) show({ daemon, ferret, file });
      });
    },
  };
};

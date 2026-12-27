/**
 * WHICH OF THE FERRET'S STORED FILES AN ATTACHMENT IS. One read of the list per chat (shared by every card under every message),
 * read again when a file is added on this device. A card asks it before it loads anything, because a large file (above 32 MiB)
 * is not on the old one-request route at all: that route answers 404 for it.
 *
 * The size and the word "large" come from this list, never from the message: a message's attachment record is strict, and an
 * older app would refuse the whole message over a new field.
 */

import { useEffect, useState } from 'react';
import type { StoredFile } from '../../contract/index.ts';
import { useOptionalConversationClient } from '../client.ts';
import type { ConversationCaller } from '../composer/seam.ts';
import { listStoredFiles, onFilesChanged } from './stored-files.ts';

const lists = new WeakMap<object, Map<string, Promise<readonly StoredFile[]>>>();

/** The one shared read of a ferret's list on this client (made once, until something forgets it). */
export const sharedFileList = (client: ConversationCaller, ferretId: string): Promise<readonly StoredFile[]> => {
  let byFerret = lists.get(client);
  if (byFerret === undefined) {
    byFerret = new Map();
    lists.set(client, byFerret);
  }
  const held = byFerret.get(ferretId);
  if (held !== undefined) return held;
  // A card on the screen only SHOWS the file: its read is quiet, so a chip never raises a passkey question nobody asked for.
  const read = listStoredFiles(client, ferretId, undefined, true);
  byFerret.set(ferretId, read);
  // A read that failed is not kept: the next card asks again.
  read.catch(() => {
    if (byFerret.get(ferretId) === read) byFerret.delete(ferretId);
  });
  return read;
};

/** Forgets the shared read of every ferret on `client`, so the next ask reads the list again. */
export const forgetFileLists = (client: ConversationCaller): void => {
  lists.delete(client);
};

export type StoredFileLookup =
  | { readonly state: 'pending' }
  | { readonly state: 'failed' }
  | { readonly state: 'ready'; readonly file: StoredFile | undefined };

/** The stored file `attachmentId` of `ferretId`: pending until the list is read, failed when it cannot be (the card then draws as before). */
export function useStoredFileOf(ferretId: string, attachmentId: string): StoredFileLookup {
  const client = useOptionalConversationClient();
  const [again, setAgain] = useState(0);
  const [answer, setAnswer] = useState<StoredFileLookup>(client === null ? { state: 'failed' } : { state: 'pending' });
  useEffect(() => {
    if (client === null) return;
    return onFilesChanged(() => {
      forgetFileLists(client);
      setAgain(count => count + 1);
    });
  }, [client]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `again` is the trigger that makes the read happen once more
  useEffect(() => {
    if (client === null) {
      setAnswer({ state: 'failed' });
      return;
    }
    let live = true;
    sharedFileList(client, ferretId).then(
      list => {
        if (live) setAnswer({ state: 'ready', file: list.find(file => file.id === attachmentId) });
      },
      () => {
        if (live) setAnswer({ state: 'failed' });
      },
    );
    return () => {
      live = false;
    };
  }, [client, ferretId, attachmentId, again]);
  return answer;
}

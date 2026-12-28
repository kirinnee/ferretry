/**
 * THE FILES AND THE PLACE OF AN ANSWER. Under an agenda item one press takes the item's fields, the typed words AND what is attached. An answer is
 * words, so each file goes as its `%attachment:` token: the send that types the answer into the ferret hands over every file its words name
 * (`withNamedFiles`, Mailbox). One message, so the ferret never starts on the files alone. The place is its ordinary text block.
 */

import { type ComposerExtras, formatLocationBlock, type LocationDraft } from '@ferretry/app';
import { useMemo, useRef } from 'react';
import { attachmentToken } from './attachment-plus.tsx';
import type { SharedComposerItems } from './composer-shared-items.ts';
import type { PendingAttachment } from './pending-attachments.tsx';
import { plainName } from '../../contract/stored-file-names.ts';

/** A file another of the owner's devices attached: its chip's id is this and the file's own id (`composer-shared-items.ts`). */
const SHARED = 'shared:';

const tokenOf = (entry: PendingAttachment): string | null => {
  const id = entry.view?.id ?? (entry.localId.startsWith(SHARED) ? entry.localId.slice(SHARED.length) : undefined);
  return id === undefined
    ? null
    : // The box's own name for it (its number), not the store's first name of the same content: the words say [Picture 4], the token must too.
      attachmentToken({ attachmentId: id, filename: entry.file.name });
};

/** What stands in the box beside the words, as words of an answer; or the one sentence why it cannot go now. */
export const extrasOf = (entries: readonly PendingAttachment[], location: LocationDraft | null): ComposerExtras => {
  if (entries.some(entry => entry.status === 'uploading'))
    return { wait: 'A file is still uploading. Send again in a moment.' };
  if (entries.some(entry => entry.status !== 'ready'))
    return { wait: 'A file has not been uploaded. Try it again, or take it out of the message box.' };
  if (location !== null && location.kind !== 'ready')
    return { wait: 'The place is not known yet. Send again in a moment, or take it out of the message box.' };
  const tokens = entries.map(tokenOf);
  const unnamed = entries[tokens.indexOf(null)];
  if (unnamed !== undefined)
    return {
      wait: `“${plainName(unnamed.file.name)}” cannot go with an answer: give the file a plain name, or send it in the chat.`,
    };
  return {
    words: [
      ...(tokens.length === 0 ? [] : [`${tokens.length === 1 ? 'File' : 'Files'}: ${tokens.join(' ')}`]),
      ...(location?.kind === 'ready' ? [formatLocationBlock(location.fix)] : []),
    ].join('\n\n'),
  };
};

/** The three things the box tells whoever answers with it, read at the press and never from an old draw. */
export function useAnswerExtras(
  shared: Pick<SharedComposerItems, 'entries' | 'remove'>,
  location: LocationDraft | null,
  setLocation: (location: null) => void,
) {
  const holds = shared.entries.length > 0 || location !== null;
  const now = useRef({ holds, shared, location, setLocation });
  now.current = { holds, shared, location, setLocation };
  const target = useMemo(
    () => ({
      holdsMore: () => now.current.holds,
      extras: () => extrasOf(now.current.shared.entries, now.current.location),
      clearExtras: () => {
        for (const entry of now.current.shared.entries) now.current.shared.remove(entry);
        now.current.setLocation(null);
      },
    }),
    [],
  );
  return { holds, target };
}

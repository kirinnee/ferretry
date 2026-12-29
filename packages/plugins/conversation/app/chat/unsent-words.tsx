/**
 * WORDS SOMEBODY WAS WRITING TO A FERRET THAT WAS DELETED. An old ferret can go while its page stands open, and its box goes (or shuts) with it.
 * What was in the box is still kept on this device, so it stands here, to be read and copied: nobody can send it any more. Files that were added
 * and not sent are in this page's memory alone: they are named, so nobody believes that they arrived.
 */
import { browserClipboardWriter, type ClipboardWriter, CopyButton } from '@ferretry/app/ui';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { shelfFor } from '../composer/attachment-shelf.ts';
import { type DaemonDraftStore, documentDraftStore } from '../composer/drafts.ts';
import { onWordsBack, recoverHeldWords, waitingMessages } from '../composer/instant-send.ts';
import { useSendOutbox } from '../composer/send-outbox-wiring.ts';
import { flushPendingDrafts } from '../composer/use-saved-draft.ts';
import { daemonConnection, daemonFerretKey, daemonFerretScope } from '../composer/seam.ts';

export function UnsentWords({
  daemonId,
  ferretId,
  item,
  store = documentDraftStore,
  write = browserClipboardWriter(),
}: {
  readonly daemonId: string;
  readonly ferretId: string;
  /** The item whose own box the words stood in; absent is the ferret's chat. */
  readonly item?: string | undefined;
  readonly store?: Pick<DaemonDraftStore, 'load' | 'save' | 'clear'>;
  readonly write?: ClipboardWriter;
}) {
  const scope = useMemo(
    () => daemonFerretScope(daemonConnection(daemonId), ferretId, item),
    [daemonId, ferretId, item],
  );
  const shelf = shelfFor(daemonFerretKey(scope));
  const files = useSyncExternalStore(shelf.subscribe, shelf.snapshot, shelf.snapshot);
  const [words, setWords] = useState('');
  const outbox = useSendOutbox();
  // After the commit in which the box went: a box writes its last words as it goes, and one that stays is asked to.
  // A message that was on its way in that moment is refused a little later, and its words come back then; one that a
  // closed tab left on its way is taken back here, as a box would.
  useEffect(() => {
    let here = true;
    const read = (): void => setWords(store.load(scope));
    flushPendingDrafts();
    read();
    const stop = onWordsBack(scope, read);
    void waitingMessages(outbox, scope).then(waiting => {
      if (here) recoverHeldWords(store, scope, waiting);
    });
    return () => {
      here = false;
      stop();
    };
  }, [outbox, scope, store]);
  const written = words.trim() !== '';
  if (!written && files.length === 0) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1 px-3 py-1 text-ui text-fg" data-unsent-words="">
      {written ? (
        <div className="flex min-w-0 items-start gap-sm">
          <div className="min-w-0 flex-1">
            <p className="m-0 text-meta text-muted">You had started to write:</p>
            <p className="m-0 max-h-[40vh] select-text overflow-y-auto whitespace-pre-wrap break-words">{words}</p>
          </div>
          <CopyButton label="Copy your words" text={words} touch write={write} />
        </div>
      ) : null}
      {files.length === 0 ? null : (
        <p className="m-0 break-words" data-unsent-files="">
          {files.length === 1
            ? 'This file was not sent and is not kept here'
            : 'These files were not sent and are not kept here'}
          : {files.map(entry => entry.file.name).join(', ')}
        </p>
      )}
    </div>
  );
}

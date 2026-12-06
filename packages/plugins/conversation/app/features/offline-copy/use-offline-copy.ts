/**
 * THE CHAT'S SIDE OF THE OFFLINE COPY: read this ferret's copy when the chat opens, keep it fresh from each live read,
 * and hand back the rows to draw until the live read lands.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TranscriptEntry } from '../../chat/transcript-entries.ts';
import { type ReadCopy, offlineCopy } from './offline-copy.ts';
import { entryOfCopy, selectCopy } from './select-copy.ts';

export interface OfflineCopyView {
  /** The copy's rows while the live read has not landed; `null` otherwise (nothing to show, or the live read is here). */
  readonly entries: readonly TranscriptEntry[] | null;
  /** When the copy was written, to say "as of"; absent with no entries. */
  readonly savedAt: number | undefined;
  /** Deletes this machine's copy and stops drawing it (the person's unpair is handled by the shell; `4403` calls this). */
  readonly wipe: () => void;
}

/**
 * @param entries the daemon's rows, as read (NOT the placed ones: those carry this device's unmasked unsent words)
 * @param landed whether a live read of the transcript has landed
 */
export function useOfflineCopy(
  daemonId: string,
  ferretId: string,
  entries: readonly TranscriptEntry[],
  landed: boolean,
): OfflineCopyView {
  const [copy, setCopy] = useState<ReadCopy | null>(null);
  const wiped = useRef(false);
  const saved = useRef('');

  useEffect(() => {
    let current = true;
    void offlineCopy()
      .read(daemonId, ferretId)
      .then(read => {
        if (current && !wiped.current) setCopy(read);
      });
    return () => {
      current = false;
    };
  }, [daemonId, ferretId]);

  useEffect(() => {
    if (!landed || wiped.current) return;
    const messages = selectCopy(entries);
    const signature = `${messages.length}\u0000${messages.at(-1)?.id ?? ''}\u0000${messages.at(-1)?.text.length ?? 0}`;
    if (messages.length === 0 || signature === saved.current) return;
    saved.current = signature;
    void offlineCopy().save(daemonId, ferretId, messages);
  }, [daemonId, ferretId, entries, landed]);

  const wipe = useCallback(() => {
    wiped.current = true;
    setCopy(null);
    void offlineCopy().wipe(daemonId);
  }, [daemonId]);

  const shown = useMemo(() => (landed || copy === null ? null : copy.messages.map(entryOfCopy)), [landed, copy]);
  return { entries: shown, savedAt: shown === null ? undefined : copy?.savedAt, wipe };
}

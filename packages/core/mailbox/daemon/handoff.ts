import { type FerretsApi, sendIdOfQueuedName } from '@ferretry/core-ferrets/contract';
import { handoffView, type TrustedHandoffAttachment } from '../contract/lib/send/handoff.ts';
import { readHandoffDocument } from '../contract/turn-handoff.ts';
import { tryParseSessionId, type AttachmentSource, type SendLedger, type SessionHandoff } from '../contract/index.ts';
import { SessionSendError } from './lib/delivery/mounts/session-send.ts';

/** The trailing note old revive documents carry; Ferrets currently offers no read of its setting (D-23). */
const TURN_PROTOCOL_REMINDER = 'Continue using the same completion and interaction protocol.';

/** Reads words from the hand-off, but attachment authority only from the daemon's session-keyed send ledger. */
export function handoffReader(ferrets: FerretsApi, ledger: SendLedger, source: AttachmentSource | undefined) {
  return async (id: string, name: string): Promise<SessionHandoff> => {
    const ferret = tryParseSessionId(id);
    const turn = /^turn-(\d{1,9})$/u.exec(name)?.[1];
    const file = /^queued-([\w-]{1,128})$/u.exec(name)?.[1];
    const queued = file === undefined ? undefined : sendIdOfQueuedName(file);
    const turns = ferret === undefined ? undefined : await ferrets.turns?.(ferret).catch(() => undefined);
    const found =
      turn !== undefined
        ? (await turns?.list())?.find(document => document.turn === Number(turn))
        : queued === undefined
          ? undefined
          : await turns?.readQueued?.(queued).then(text => (text === undefined ? undefined : { text, by: undefined }));
    if (found === undefined || ferret === undefined)
      throw new SessionSendError('not_found', 'that hand-off document is not there');
    const records = await ledger.list(ferret).catch(() => []);
    const record = records.find(row => (turn === undefined ? row.sendId === queued : row.turn === Number(turn)));
    const attachments: TrustedHandoffAttachment[] = [];
    const { files } = readHandoffDocument(found.text, TURN_PROTOCOL_REMINDER);
    // A file is proven by its id (from the ledger's row) and its place: the last part of a path the text lists is the name this message
    // gave it, and it counts only when the ferret's own folder holds exactly that path for that id. The same picture sent under two
    // numbers is two listed paths of one id. Words in a message prove nothing by themselves.
    const ids = [...new Set(record?.attachmentIds ?? [])];
    const taken = new Set<string>();
    for (const attachmentId of ids) {
      // IDs and filenames come from delivery/store metadata, never from parsing a footer in the person's words.
      const metadata = await source?.lookup(ferret, attachmentId).catch(() => undefined);
      if (metadata === undefined || metadata.id !== attachmentId) continue;
      for (const file of files) {
        if (taken.has(file.path)) continue;
        const filename = file.path.slice(file.path.lastIndexOf('/') + 1);
        const path = await turns?.attachmentFile?.(attachmentId, filename).catch(() => undefined);
        if (path === undefined || path !== file.path) continue;
        // Read and verify original bytes only for a scope-proved copy that will actually receive an id.
        // A file above 32 MiB lies once in the ferret's own folder: it is shown by its note, never read back whole.
        const stored =
          metadata.large === true
            ? { attachment: metadata }
            : await source?.download(ferret, attachmentId).catch(() => undefined);
        if (stored === undefined || stored.attachment.id !== attachmentId) continue;
        taken.add(path);
        attachments.push({ path, attachmentId, filename, mime: stored.attachment.mime });
      }
    }
    return handoffView(name, found.text, { reminder: TURN_PROTOCOL_REMINDER, attachments }, found.by);
  };
}
